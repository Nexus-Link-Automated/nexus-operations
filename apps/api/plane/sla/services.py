# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Keeping timers in step with what happens, and noticing warnings and breaches.

- `sync_request(request_id)`: (re)decides a request's timer: made once the workspace has a policy, its primary work
  item, its policy; replays it from the start (`replay`) when any of those changed. Called when a request is saved,
  by the reconcile pass (links, property values, deletions, which Plane makes with bulk queries that send no
  signals), on a priority change, and for every open request when a policy changes (`recompute_workspace`).
- `on_work_item_activity(...)`: called by `issue_activity` once it saved a change's activities. State changes of a
  primary work item and responses (comments and state changes by a member) move the timers on incrementally.
- `check_due(now)`: the beat task. Timers whose `next_check_at` has come are locked (`skip_locked`), moved on to now,
  and each crossing not handled yet gets one `SLAEvent` (unique per crossing) and, after commit, its automation event
  and default escalation (`plane.sla.escalation`).
"""

from __future__ import annotations

import logging
from datetime import datetime, timedelta

from django.core.cache import cache
from django.db import IntegrityError, transaction
from django.db.models import Max, Q
from django.utils import timezone

from plane.sla import clock
from plane.sla.calendar import ALWAYS
from plane.sla.models import METRICS, SLAEvent, SLAEventKind, SLAPolicy, SLATimer
from plane.sla.policies import CLOSED_GROUPS, calendar_for, choose, context_for, pauses
from plane.utils.exception_logger import log_exception

logger = logging.getLogger(__name__)

CHECK_BATCH = 200
RECOMPUTE_BATCH = 200
# Rows read per source per reconcile pass (a source with more carries on from where it stopped next pass).
RECONCILE_LIMIT = 200
# Requests synced inside the beat task per pass; the rest are queued as `sync_sla_request` tasks.
RECONCILE_INLINE = 300
RECONCILE_KEY = "sla:reconcile:cursors"
# Rows are noticed by their timestamps, set before their transaction commits: look back a little further.
RECONCILE_OVERLAP = timedelta(minutes=5)
MEMBER_ROLE = 15

_CROSSINGS = (
    (SLAEventKind.WARNING, "warned_at", "warning_sent"),
    (SLAEventKind.BREACHED, "breached_at", "breach_sent"),
)


# --------------------------------------------------------------------------- lookups


def enabled_policies(workspace_id) -> list[SLAPolicy]:
    return list(SLAPolicy.objects.filter(workspace_id=workspace_id, enabled=True).order_by("sort_order", "created_at"))


def workspace_has_policies(workspace_id) -> bool:
    return SLAPolicy.objects.filter(workspace_id=workspace_id, enabled=True).exists()


def primary_link(customer_request):
    """The request's earliest linked work item that still exists (and isn't a draft)."""
    from plane.nexus.models import CustomerWorkItem

    return (
        CustomerWorkItem.objects.filter(
            customer_request=customer_request, issue__deleted_at__isnull=True, issue__is_draft=False
        )
        .select_related("issue", "issue__state")
        .order_by("created_at", "id")
        .first()
    )


class Responders:
    """Who counts as responding: an active workspace member (not a guest), not a bot, not whoever recorded the
    request."""

    def __init__(self, workspace_id, requester_id):
        self.workspace_id = workspace_id
        self.requester_id = str(requester_id) if requester_id else None
        self._known: dict[str, bool] = {}

    def __call__(self, actor_id) -> bool:
        if not actor_id:
            return False
        actor_id = str(actor_id)
        if actor_id not in self._known:
            from plane.db.models import WorkspaceMember

            self._known[actor_id] = actor_id != self.requester_id and (
                WorkspaceMember.objects.filter(
                    workspace_id=self.workspace_id,
                    member_id=actor_id,
                    is_active=True,
                    role__gte=MEMBER_ROLE,
                    member__is_active=True,
                    member__is_bot=False,
                ).exists()
            )
        return self._known[actor_id]


def _is_response(activity) -> bool:
    return (activity.field == "state" and activity.verb == "updated") or (
        activity.field == "comment" and activity.verb == "created"
    )


def first_response_at(customer_request, started_at, responders: Responders):
    """The first state change or comment by a responder on any of the request's linked work items, at or after the
    request was made and the work item was linked."""
    from plane.db.models import IssueActivity
    from plane.nexus.models import CustomerWorkItem

    links = CustomerWorkItem.objects.filter(customer_request=customer_request, issue__deleted_at__isnull=True)
    scope = Q()
    for issue_id, linked_at in links.values_list("issue_id", "created_at"):
        scope |= Q(issue_id=issue_id, created_at__gte=max(started_at, linked_at))
    if not scope:
        return None
    candidates = (
        IssueActivity.objects.filter(scope)
        .filter(Q(field="state", verb="updated") | Q(field="comment", verb="created"))
        .exclude(actor__isnull=True)
        .order_by("created_at")
        .values_list("actor_id", "created_at")
    )
    for actor_id, created_at in candidates.iterator(chunk_size=200):
        if responders(actor_id):
            return created_at
    return None


def _states(ids):
    from plane.db.models import State

    ids = {pk for pk in ids if pk}
    return {str(state.pk): state for state in State.all_state_objects.filter(pk__in=ids)}


def _state_condition(policy, state):
    """(closed, paused) for a work item in `state` (None: no work item)."""
    if state is None:
        return False, False
    closed = state.group in CLOSED_GROUPS
    return closed, (not closed and pauses(policy, state))


# --------------------------------------------------------------------------- replay


def replay(timer: SLATimer, customer_request, policy, link, now) -> None:
    """Recompute the timer from the start with `policy` (None: not measured) and primary `link`."""
    from plane.db.models import IssueActivity

    targets = {metric: policy.target(metric) for metric in METRICS} if policy else {}
    clock.reset(timer, customer_request.created_at, targets)
    calendar = calendar_for(policy) if policy else ALWAYS
    percent = policy.warning_percent if policy else 80
    clock.project(timer, calendar, percent)
    started_at = timer.started_at

    events = []  # (instant, order, kind, payload)
    if link is not None:
        linked_at = max(started_at, link.created_at)
        changes = list(
            IssueActivity.objects.filter(issue_id=link.issue_id, field="state", verb="updated")
            .order_by("created_at")
            .values_list("created_at", "old_identifier", "new_identifier")
        )
        before = [change for change in changes if change[0] <= linked_at]
        if before:
            state_at_link = before[-1][2]
        elif changes and changes[0][1]:
            state_at_link = changes[0][1]
        else:
            state_at_link = link.issue.state_id
        events.append((linked_at, 0, "state", str(state_at_link) if state_at_link else None))
        for created_at, _old, new in changes:
            if created_at > linked_at:
                events.append((created_at, 0, "state", str(new) if new else None))
    responded = first_response_at(
        customer_request, started_at, Responders(timer.workspace_id, customer_request.created_by_id)
    )
    if responded is not None:
        events.append((responded, 1, "response", None))
    if customer_request.archived_at is not None:
        events.append((max(started_at, customer_request.archived_at), 2, "archive", None))

    states = _states(payload for _at, _order, kind, payload in events if kind == "state")
    for at, _order, kind, payload in sorted(events, key=lambda event: (event[0], event[1])):
        if at > now:
            break
        if kind == "state":
            closed, paused = _state_condition(policy, states.get(payload))
            clock.apply_state(timer, at, closed=closed, paused=paused, calendar=calendar)
        elif kind == "response":
            clock.apply_response(timer, at, calendar)
        else:
            clock.apply_archive(timer, at, calendar)
        clock.project(timer, calendar, percent)
    clock.advance(timer, now, calendar)
    clock.project(timer, calendar, percent)


_PROJECTED = {SLAEventKind.WARNING: "warn_at", SLAEventKind.BREACHED: "due_at"}


def _crossings(timer):
    """Each crossing as noted, or else as projected: a replay that finds a crossing where it was already expected
    (the beat had not come round to it yet) is not a new one."""
    return {
        (metric, kind): timer.get(metric, crossed) or timer.get(metric, _PROJECTED[kind])
        for metric in METRICS
        for kind, crossed, _sent in _CROSSINGS
    }


def _sent_flags(timer):
    return {(metric, kind): timer.get(metric, sent) for metric in METRICS for kind, _crossed, sent in _CROSSINGS}


def _settle_sent(timer, before_crossings, before_sent, silent: bool) -> list:
    """After a replay: a crossing that is the same as before keeps whether it was handled; a new or moved one is not
    handled yet, unless `silent` (a policy was applied or changed), when it is recorded without sending anything.
    Returns the silent events to record."""
    silent_events = []
    for metric in METRICS:
        for kind, crossed, sent in _CROSSINGS:
            key = (metric, kind)
            now_crossed = timer.get(metric, crossed)
            if now_crossed is not None and now_crossed == before_crossings.get(key):
                timer.put(metric, sent, before_sent.get(key, False))
            elif now_crossed is not None and silent:
                timer.put(metric, sent, True)
                silent_events.append((metric, kind, now_crossed))
            else:
                timer.put(metric, sent, False)
    timer.next_check_at = clock.next_check(timer)
    return silent_events


def _record_events(timer, entries, *, silent: bool) -> list[SLAEvent]:
    """One SLAEvent per crossing; returns the ones made now (an existing one means it was handled already)."""
    made = []
    for metric, kind, crossed_at in entries:
        try:
            with transaction.atomic():
                event, created = SLAEvent.objects.get_or_create(
                    timer=timer,
                    metric=metric,
                    kind=kind,
                    crossed_at=crossed_at,
                    defaults={"workspace_id": timer.workspace_id, "policy_id": timer.policy_id, "silent": silent},
                )
        except IntegrityError:
            continue
        if created:
            made.append(event)
    return made


# --------------------------------------------------------------------------- one request


def _still_closed(customer_request, link) -> bool:
    if customer_request.archived_at is not None:
        return True
    return link is not None and link.issue.state is not None and link.issue.state.group in CLOSED_GROUPS


def sync_request(request_id, *, silent: bool = False, force: bool = False, now=None) -> SLATimer | None:
    """Bring one request's timer in step. `force` replays even when nothing it depends on changed; `silent` records
    crossings a replay finds without sending them (used when policies change)."""
    from plane.nexus.models import CustomerRequest

    now = now or timezone.now()
    with transaction.atomic():
        customer_request = CustomerRequest.all_objects.filter(pk=request_id).select_related("customer").first()
        timer = SLATimer.objects.select_for_update().filter(customer_request_id=request_id).first()
        if customer_request is None or customer_request.deleted_at or customer_request.customer.deleted_at:
            if timer is not None:
                timer.delete(soft=False)
            return None
        link = primary_link(customer_request)
        creating = timer is None
        if creating:
            # Requests already resolved when a workspace gets its first policy get no timer.
            if not workspace_has_policies(customer_request.workspace_id) or _still_closed(customer_request, link):
                return None
            timer = SLATimer(
                workspace_id=customer_request.workspace_id,
                customer_id=customer_request.customer_id,
                customer_request=customer_request,
                started_at=customer_request.created_at,
                checkpoint_at=customer_request.created_at,
            )
        elif timer.closed and _still_closed(customer_request, link):
            # A resolved request keeps the result it had (policy changes do not rewrite history).
            return timer

        issue = link.issue if link is not None else None
        policy = choose(enabled_policies(customer_request.workspace_id), context_for(customer_request, issue))
        changed = (
            creating
            or force
            or (policy.pk if policy else None) != timer.policy_id
            or (policy.version if policy else 0) != timer.policy_version
            or (issue.pk if issue else None) != timer.issue_id
            or (link.created_at if link else None) != timer.issue_linked_at
            or (customer_request.archived_at is not None) != timer.request_archived
        )
        if not changed:
            return timer
        before_crossings, before_sent = _crossings(timer), _sent_flags(timer)
        timer.policy = policy
        timer.policy_version = policy.version if policy else 0
        timer.policy_name = policy.name if policy else ""
        timer.issue = issue
        timer.project_id = issue.project_id if issue else None
        timer.issue_linked_at = link.created_at if link else None
        replay(timer, customer_request, policy, link, now)
        silent_events = _settle_sent(timer, before_crossings, before_sent, silent)
        try:
            with transaction.atomic():
                timer.save()
        except IntegrityError:
            # Another worker made this request's timer first.
            return SLATimer.objects.filter(customer_request_id=request_id).first()
        _record_events(timer, silent_events, silent=True)
        return timer


def queue_sync(request_id) -> None:
    def send():
        from plane.sla.tasks import sync_sla_request

        try:
            sync_sla_request.delay(str(request_id))
        except Exception as error:
            log_exception(error)

    transaction.on_commit(send)


# --------------------------------------------------------------------------- work item activity


def on_work_item_activity(type, activities, issue_id, workspace_id, actor_id=None) -> None:
    """Called by `issue_activity` once a change's activities are saved. Never raises. Costs one indexed query in a
    workspace without SLA policies; otherwise runs in its own savepoint (each request in one of its own), so an
    error here cannot spoil a transaction the caller is in, nor the other requests' timers."""
    if not issue_id:
        return
    try:
        if not workspace_has_policies(workspace_id):
            return
        with transaction.atomic():
            _on_work_item_activity(type, activities, issue_id)
    except Exception as error:
        log_exception(error)


def _isolated(function, *args, **kwargs) -> None:
    try:
        with transaction.atomic():
            function(*args, **kwargs)
    except Exception as error:
        log_exception(error)


def _on_work_item_activity(type, activities, issue_id) -> None:
    from plane.nexus.models import CustomerWorkItem

    links = list(
        CustomerWorkItem.objects.filter(
            issue_id=issue_id, customer_request__isnull=False, customer_request__deleted_at__isnull=True
        ).values_list("customer_request_id", flat=True)
    )
    if not links:
        return
    if type == "issue.activity.deleted":
        for request_id in dict.fromkeys(links):
            _isolated(sync_request, request_id)
        return
    moving = sorted(
        (activity for activity in activities if _is_response(activity)), key=lambda activity: activity.created_at
    )
    rematch = any(activity.field in ("priority", "project") for activity in activities)
    if not moving and not rematch:
        return
    for request_id in dict.fromkeys(links):
        _isolated(_apply_to_request, request_id, issue_id, moving, rematch)


def _apply_to_request(request_id, issue_id, activities, rematch: bool) -> None:
    now = timezone.now()
    with transaction.atomic():
        timer = (
            SLATimer.objects.select_for_update(of=("self",))
            .filter(customer_request_id=request_id)
            .select_related("policy", "customer_request")
            .first()
        )
        if timer is None or timer.policy is None or rematch:
            # A priority change may pick another policy; either way the replay covers these activities (saved).
            sync_request(request_id, force=rematch and timer is not None, now=now)
            return
        policy = timer.policy
        link = primary_link(timer.customer_request)
        stale = (
            policy is None
            or not policy.enabled
            or policy.version != timer.policy_version
            or (link.issue_id if link else None) != timer.issue_id
            or (link.created_at if link else None) != timer.issue_linked_at
            or any(activity.created_at < timer.checkpoint_at for activity in activities)
        )
        if stale:
            sync_request(request_id, force=True, now=now)
            return
        if not activities:
            return
        calendar = calendar_for(policy)
        responders = Responders(timer.workspace_id, timer.customer_request.created_by_id)
        primary = str(timer.issue_id) == str(issue_id)
        states = _states(str(a.new_identifier) for a in activities if a.field == "state" and a.new_identifier)
        from plane.nexus.models import CustomerWorkItem

        linked_at = (
            CustomerWorkItem.objects.filter(customer_request_id=request_id, issue_id=issue_id)
            .aggregate(at=Max("created_at"))
            .get("at")
        )
        for activity in activities:
            at = activity.created_at
            if activity.field == "state" and primary:
                state = states.get(str(activity.new_identifier)) if activity.new_identifier else None
                closed, paused = _state_condition(policy, state)
                clock.apply_state(timer, at, closed=closed, paused=paused, calendar=calendar)
            if (
                timer.fr_stopped_at is None
                and linked_at is not None
                and at >= max(timer.started_at, linked_at)
                and responders(activity.actor_id)
            ):
                clock.apply_response(timer, at, calendar)
            clock.project(timer, calendar, policy.warning_percent)
        timer.save()


# --------------------------------------------------------------------------- the beat task


def check_due(now=None, batch: int = CHECK_BATCH) -> int:
    """Move on the timers whose next check has come and handle each crossing once. Returns the events sent."""
    now = now or timezone.now()
    sent = []
    with transaction.atomic():
        timers = list(
            SLATimer.objects.select_for_update(skip_locked=True, of=("self",))
            .filter(next_check_at__isnull=False, next_check_at__lte=now)
            .select_related("policy")
            .order_by("next_check_at")[:batch]
        )
        for timer in timers:
            try:
                with transaction.atomic():
                    sent.extend(_check_timer(timer, now))
            except Exception as error:
                log_exception(error)
        for event in sent:
            _queue_emit(event)
    return len(sent)


def _check_timer(timer: SLATimer, now) -> list[SLAEvent]:
    policy = timer.policy
    if policy is None:
        timer.next_check_at = None
        timer.save(update_fields=["next_check_at", "updated_at"])
        return []
    if not timer.closed and (not policy.enabled or policy.version != timer.policy_version):
        # The policy changed and the recompute has not reached this timer yet: do it now, quietly.
        sync_request(timer.customer_request_id, silent=True, force=True, now=now)
        return []
    calendar = calendar_for(policy)
    clock.advance(timer, now, calendar)
    clock.project(timer, calendar, policy.warning_percent)
    due = []
    for metric in METRICS:
        breach_now = timer.get(metric, "breached_at") is not None and not timer.get(metric, "breach_sent")
        for kind, crossed, flag in _CROSSINGS:
            instant = timer.get(metric, crossed)
            if instant is None or timer.get(metric, flag) or instant > now:
                continue
            timer.put(metric, flag, True)
            # A warning first noticed together with its breach (the beat was away), or after its clock stopped
            # (answered or resolved in the meantime), is recorded, not sent.
            stopped = timer.get(metric, "stopped_at") is not None
            due.append((metric, kind, instant, kind == SLAEventKind.WARNING and (breach_now or stopped)))
    timer.next_check_at = clock.next_check(timer)
    timer.save()
    made = []
    for metric, kind, instant, quiet in due:
        made.extend(event for event in _record_events(timer, [(metric, kind, instant)], silent=quiet) if not quiet)
    return made


def _queue_emit(event: SLAEvent) -> None:
    def send():
        from plane.sla.tasks import emit_sla_event

        try:
            emit_sla_event.delay(str(event.id))
        except Exception as error:
            log_exception(error)

    transaction.on_commit(send)


# --------------------------------------------------------------------------- reconcile and recompute


def _reconcile_sources():
    """What the reconcile pass reads: (name, rows, timestamp field, value, whether the value is a request or a
    customer id)."""
    from plane.nexus.models import Customer, CustomerPropertyValue, CustomerRequest, CustomerWorkItem

    links = CustomerWorkItem.all_objects.filter(customer_request__isnull=False)
    return (
        ("link.created", links, "created_at", "customer_request_id", "request"),
        ("link.deleted", links, "deleted_at", "customer_request_id", "request"),
        # updated_at is set on creation too.
        ("request.updated", CustomerRequest.all_objects, "updated_at", "pk", "request"),
        ("request.deleted", CustomerRequest.all_objects, "deleted_at", "pk", "request"),
        ("value.created", CustomerPropertyValue.all_objects, "created_at", "customer_id", "customer"),
        ("value.deleted", CustomerPropertyValue.all_objects, "deleted_at", "customer_id", "customer"),
        ("customer.deleted", Customer.all_objects, "deleted_at", "pk", "customer"),
    )


def _load_cursors() -> dict:
    value = cache.get(RECONCILE_KEY)
    return value if isinstance(value, dict) else {}


def _read_source(queryset, field, value, cursor, default_since, limit):
    """Up to `limit` rows changed after the source's cursor, oldest first. A cursor is `[iso, None]` (caught up at
    that instant: read from a little before it, as rows are stamped before they commit) or `[iso, pk]` (paging
    through more rows than one pass reads: carry on strictly after that row)."""
    try:
        at = datetime.fromisoformat(cursor[0])
        pk = cursor[1]
    except (TypeError, ValueError, IndexError, KeyError):
        at, pk = default_since, None
    if pk:
        queryset = queryset.filter(Q(**{f"{field}__gt": at}) | Q(**{field: at, "pk__gt": pk}))
    else:
        queryset = queryset.filter(**{f"{field}__gte": at - RECONCILE_OVERLAP})
    rows = queryset.order_by(field, "pk").values_list(field, "pk", *([] if value == "pk" else [value]))[:limit]
    return [(row[0], row[1], row[-1]) for row in rows]


def reconcile(now=None, limit: int = RECONCILE_LIMIT, inline: int = RECONCILE_INLINE) -> int:
    """Sync the requests whose links, property values or rows changed since the last pass (Plane changes those with
    bulk queries, which send no signals). Requests of workspaces with policies only.

    Each source keeps its own cursor (in the cache), read oldest first: a burst of more changes than one pass reads
    is worked through over the next passes, and the cursor always moves on. Returns the requests synced or queued."""
    now = now or timezone.now()
    workspaces = list(SLAPolicy.objects.filter(enabled=True).values_list("workspace_id", flat=True).distinct())
    cursors = _load_cursors()
    caught_up = [now.isoformat(), None]
    if not workspaces:
        cache.set(RECONCILE_KEY, {name: caught_up for name, *_rest in _reconcile_sources()}, timeout=None)
        return 0
    default_since = now - timedelta(hours=1)

    request_ids: dict = {}
    customers: set = set()
    for name, queryset, field, value, kind in _reconcile_sources():
        rows = _read_source(
            queryset.filter(workspace_id__in=workspaces), field, value, cursors.get(name), default_since, limit
        )
        for _at, _pk, target in rows:
            if kind == "request":
                request_ids[target] = None
            else:
                customers.add(target)
        if len(rows) < limit:
            cursors[name] = caught_up
        else:
            last_at, last_pk, _target = rows[-1]
            cursors[name] = [last_at.isoformat(), str(last_pk)]
    if customers:
        # A customer's properties changed (their open requests may match another policy now), or it was deleted.
        for request_id in (
            SLATimer.objects.filter(customer_id__in=customers)
            .filter(Q(closed=False) | Q(customer__deleted_at__isnull=False))
            .values_list("customer_request_id", flat=True)
        ):
            request_ids[request_id] = None

    count = 0
    for index, request_id in enumerate(request_ids):
        try:
            if index < inline:
                sync_request(request_id, now=now)
            else:
                from plane.sla.tasks import sync_sla_request

                sync_sla_request.delay(str(request_id))
            count += 1
        except Exception as error:
            log_exception(error)
    cache.set(RECONCILE_KEY, cursors, timeout=None)
    return count


def recompute_workspace(workspace_id, after=None, batch: int = RECOMPUTE_BATCH):
    """Replay a batch of the workspace's open requests with the policies as they are now (quietly). Returns the last
    request id done when there may be more."""
    from plane.nexus.models import CustomerRequest

    queryset = CustomerRequest.objects.filter(workspace_id=workspace_id).order_by("id")
    if after:
        queryset = queryset.filter(id__gt=after)
    ids = list(queryset.values_list("id", flat=True)[:batch])
    for request_id in ids:
        try:
            sync_request(request_id, silent=True, force=True)
        except Exception as error:
            log_exception(error)
    return str(ids[-1]) if len(ids) == batch else None


def queue_recompute(workspace_id) -> None:
    def send():
        from plane.sla.tasks import recompute_sla_timers

        try:
            recompute_sla_timers.delay(str(workspace_id))
        except Exception as error:
            log_exception(error)

    transaction.on_commit(send)
