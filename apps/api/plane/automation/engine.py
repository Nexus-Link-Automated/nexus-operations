# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Running rules: which rules an event sets off, the guards, and carrying out a run.

1. `dispatch(event)` finds the enabled rules listening for the event's kind (the project's and the workspace's),
   applies the guards and records a queued run for each rule that should run.
2. `execute(run_id)` (the `execute_automation_run` task) checks the conditions against the work item as it is then
   and runs the actions in order as the workspace's Automation bot, logging each one's result. The first failure
   stops the rest (logged as skipped).

Guards:

- A rule never reacts to a change its own actions made.
- Changes made by any rule's actions (and anything else the Automation bot does) are ignored unless the rule sets
  `run_on_automation_events`. Each such change carries `automation.depth`, one more than the run that made it; at
  `AUTOMATION_MAX_DEPTH` (3) the chain stops and the run is logged as skipped.
- Each rule runs at most `max_runs_per_hour` times in an hour; events past that are dropped and counted on the rule.
- `(rule, event id)` is unique, so a redelivered event does not run a rule twice; a retried run skips the actions
  that already succeeded.
"""

from __future__ import annotations

import logging
import uuid
from dataclasses import dataclass, field
from datetime import timedelta

from crum import impersonate
from django.conf import settings
from django.db import IntegrityError, InterfaceError, OperationalError, transaction
from django.db.models import F, Q
from django.utils import timezone

from plane.automation import actions as _actions  # noqa: F401  (registers the action types)
from plane.automation import conditions as conditions_module
from plane.automation import cron
from plane.automation import triggers as _triggers  # noqa: F401  (registers the trigger types)
from plane.automation.bot import automation_bot, is_automation_bot
from plane.automation.events import MANUAL, SCHEDULE
from plane.automation.exceptions import ActionFailed, TooMany
from plane.automation.models import AutomationRule, AutomationRun, RunStatus
from plane.automation.registry import ACTIONS, TRIGGERS, ConfigError, RuleScopeContext
from plane.automation.templates import variables_for
from plane.utils.exception_logger import log_exception

logger = logging.getLogger(__name__)

DEFAULT_MAX_DEPTH = 3
MAX_ATTEMPTS = 3
SCHEDULE_BATCH = 100
# Longer than a run may take (the task's hard time limit), so a RUNNING run older than this was lost with its worker.
RUN_STALE_SECONDS = 180
# A queued run waits at most a minute for its retry; one queued this long lost its task message.
QUEUED_STALE_SECONDS = 300


class RetryableActionError(Exception):
    """A failure worth trying again (a webhook's receiver down or slow). After `MAX_ATTEMPTS` it fails the run."""


class RetryLater(Exception):
    def __init__(self, countdown: int):
        super().__init__(f"retry in {countdown}s")
        self.countdown = countdown


def max_depth() -> int:
    try:
        return max(1, int(getattr(settings, "AUTOMATION_MAX_DEPTH", DEFAULT_MAX_DEPTH)))
    except (TypeError, ValueError):
        return DEFAULT_MAX_DEPTH


def _origin() -> str:
    from plane.utils.host import base_host

    try:
        return base_host(request=None, is_app=True)
    except Exception:
        return ""


@dataclass
class ActionContext:
    """What an action runs with. `issue` may be None (schedule, customer request) until create_work_item sets it."""

    rule: AutomationRule
    event: dict
    issue: object = None
    run: AutomationRun | None = None
    bot: object = None
    depth: int = 0
    dry_run: bool = False
    origin: str = ""
    # Earlier actions' details, by index, for later ones to use.
    outputs: dict = field(default_factory=dict)
    # The index of the action running now.
    action_index: int = 0

    @property
    def workspace(self):
        return self.rule.workspace

    def marker(self) -> dict:
        """What the changes this run makes carry, so the rules they set off know where they came from."""
        return {
            "depth": self.depth + 1,
            "rule_id": str(self.rule.id),
            "run_id": str(self.run.id) if self.run else None,
        }

    def variables(self) -> dict:
        return variables_for(self.rule, self.issue, self.event, self.origin)


# --------------------------------------------------------------------------- the rule as stored


def definition(rule: AutomationRule) -> dict:
    return {
        "name": rule.name,
        "trigger_type": rule.trigger_type,
        "trigger_config": rule.trigger_config,
        "conditions": rule.conditions,
        "actions": rule.actions,
    }


def runtime_scope(rule: AutomationRule) -> RuleScopeContext:
    return RuleScopeContext(workspace=rule.workspace, project=rule.project, user=rule.owner, runtime=True)


def schedule_next(rule: AutomationRule, after=None):
    """When a schedule rule runs next (None when it is not one, or is off)."""
    if rule.trigger_type != SCHEDULE or not rule.enabled:
        return None
    config = rule.trigger_config or {}
    try:
        return cron.next_fire(config.get("cron", ""), config.get("timezone") or "UTC", after or timezone.now())
    except (cron.CronError, ValueError):
        return None


# --------------------------------------------------------------------------- dispatch


def _from_automation(event: dict) -> bool:
    return bool(event.get("automation")) or is_automation_bot(event.get("actor_id"))


def _depth(event: dict) -> int:
    try:
        return int((event.get("automation") or {}).get("depth") or 0)
    except (TypeError, ValueError):
        return 0


def _over_limit(rule: AutomationRule) -> bool:
    """Runs that did (or may still do) something count; ones whose conditions did not hold, or that were skipped, do
    not, so a rule with narrow conditions in a busy project does not drop the events it is waiting for."""
    since = timezone.now() - timedelta(hours=1)
    return (
        AutomationRun.objects.filter(rule=rule, created_at__gte=since)
        .exclude(status__in=(RunStatus.NOT_MATCHED, RunStatus.SKIPPED))
        .count()
        >= rule.max_runs_per_hour
    )


def _record(
    rule: AutomationRule, event: dict, *, status=RunStatus.QUEUED, error="", triggered_by=None, rate_limit=True
):
    """Record a run under the rule's lock (so concurrent events count against the limit one at a time). None when the
    rule is gone or off, the event already ran it, or it is over its hourly limit."""
    with transaction.atomic():
        locked = AutomationRule.objects.select_for_update().filter(pk=rule.pk).select_related("workspace").first()
        if locked is None or (not locked.enabled and event.get("kind") != MANUAL):
            return None
        if rate_limit and _over_limit(locked):
            AutomationRule.objects.filter(pk=locked.pk).update(
                rate_limited_count=F("rate_limited_count") + 1, last_rate_limited_at=timezone.now()
            )
            if event.get("kind") == MANUAL:
                raise TooMany(
                    f"This rule already ran {locked.max_runs_per_hour} times in the last hour.",
                    code="RULE_RATE_LIMITED",
                )
            logger.info("automation: rule %s over its hourly limit, event %s dropped", locked.pk, event.get("id"))
            return None
        try:
            with transaction.atomic():
                run = AutomationRun.objects.create(
                    rule=locked,
                    workspace_id=locked.workspace_id,
                    # A workspace rule's run is about the event's project: who may read it depends on it.
                    project_id=locked.project_id or event.get("project_id"),
                    issue_id=event.get("issue_id"),
                    event_id=str(event["id"])[:128],
                    trigger_type=locked.trigger_type,
                    event=event,
                    definition=definition(locked),
                    depth=_depth(event),
                    triggered_by=triggered_by,
                    status=status,
                    error=error,
                    finished_at=timezone.now() if status != RunStatus.QUEUED else None,
                )
        except IntegrityError:
            # This event already ran (or is running) this rule.
            return None
    return run


def consider(rule: AutomationRule, event: dict, from_automation: bool | None = None) -> AutomationRun | None:
    """The guards for one rule and one event; the queued run, a skipped one (loop protection), or None."""
    trigger = TRIGGERS.get(rule.trigger_type)
    if trigger is None or event.get("kind") not in trigger.events:
        return None
    automation = event.get("automation") or {}
    if automation.get("rule_id") == str(rule.id):
        return None
    if from_automation is None:
        from_automation = _from_automation(event)
    if from_automation and not rule.run_on_automation_events:
        return None
    if event.get("project_id") and rule.project_id and str(rule.project_id) != str(event["project_id"]):
        return None
    if str(rule.workspace_id) != str(event.get("workspace_id")):
        return None
    if not trigger.matches(rule.trigger_config or {}, event):
        return None
    if _depth(event) >= max_depth():
        return _record(
            rule,
            event,
            status=RunStatus.SKIPPED,
            error=f"Loop protection: this change came from a chain of {_depth(event)} automation runs.",
            rate_limit=False,
        )
    return _record(rule, event)


def rules_for(event: dict):
    kinds = [key for key, trigger in TRIGGERS.items() if event.get("kind") in trigger.events]
    scope = Q(project__isnull=True)
    if event.get("project_id"):
        scope |= Q(project_id=event["project_id"])
    return (
        AutomationRule.objects.filter(
            scope, workspace_id=event.get("workspace_id"), enabled=True, trigger_type__in=kinds
        )
        .select_related("workspace", "project")
        .order_by("created_at")
    )


def dispatch(event: dict) -> list[AutomationRun]:
    """Record a run for each rule the event sets off; returns the queued ones (to execute)."""
    from plane.db.models import Issue

    queued = []
    # Drafts, intake items and archived work items set nothing off (a work item created in intake is "created").
    if event.get("issue_id") and not Issue.issue_objects.filter(pk=event["issue_id"]).exists():
        return queued
    rules = list(rules_for(event))
    # Once per event, not per rule: whether the Automation bot made the change.
    from_automation = _from_automation(event) if rules else False
    for rule in rules:
        try:
            run = consider(rule, event, from_automation)
        except Exception as error:
            log_exception(error)
            continue
        if run is not None and run.status == RunStatus.QUEUED:
            queued.append(run)
    return queued


def _queue_execution(run: AutomationRun) -> None:
    def send():
        from plane.automation.tasks import execute_automation_run

        execute_automation_run.delay(str(run.id))

    transaction.on_commit(send)


def start_manual(rule: AutomationRule, user, issue=None) -> AutomationRun:
    """A run by hand, on `issue` or none; raises TooMany past the rule's hourly limit."""
    event = {
        "id": f"manual:{uuid.uuid4()}",
        "kind": MANUAL,
        "workspace_id": str(rule.workspace_id),
        "project_id": str(issue.project_id)
        if issue is not None
        else (str(rule.project_id) if rule.project_id else None),
        "issue_id": str(issue.id) if issue is not None else None,
        "actor_id": str(user.id),
        "changes": [],
        "automation": None,
        "at": timezone.now().isoformat(),
    }
    run = _record(rule, event, triggered_by=user)
    if run is None:
        from plane.automation.exceptions import Conflict

        raise Conflict("The rule could not be run.", code="RULE_NOT_RUNNABLE")
    _queue_execution(run)
    return run


def run_due_schedules(now=None) -> int:
    """Record and queue a run for every schedule rule that is due, and move each to its next time. Rules locked by
    another beat run are skipped (`skip_locked`), so two schedulers never run the same time twice."""
    now = now or timezone.now()
    count = 0
    with transaction.atomic():
        due = list(
            AutomationRule.objects.select_for_update(skip_locked=True, of=("self",))
            .filter(trigger_type=SCHEDULE, enabled=True, next_run_at__isnull=False, next_run_at__lte=now)
            # Not for a project that was archived or deleted (Plane deletes projects softly; the rule stays).
            .filter(Q(project__isnull=True) | Q(project__deleted_at__isnull=True, project__archived_at__isnull=True))
            .select_related("workspace", "project")
            .order_by("next_run_at")[:SCHEDULE_BATCH]
        )
        for rule in due:
            when = rule.next_run_at
            event = {
                "id": f"schedule:{rule.id}:{when.isoformat()}",
                "kind": SCHEDULE,
                "workspace_id": str(rule.workspace_id),
                "project_id": str(rule.project_id) if rule.project_id else None,
                "issue_id": None,
                "actor_id": None,
                "changes": [],
                "automation": None,
                "at": when.isoformat(),
            }
            run = _record(rule, event)
            # Times missed while the scheduler was down are not caught up: the next one is after now.
            AutomationRule.objects.filter(pk=rule.pk).update(next_run_at=schedule_next(rule, now), last_run_at=now)
            if run is not None:
                _queue_execution(run)
                count += 1
    return count


def recover_stale_runs(now=None) -> int:
    """Queue again the runs whose task was lost: queued for long, or running past any run's time. Each resumes
    where it stopped (the actions that succeeded are not repeated) until it runs out of attempts."""
    now = now or timezone.now()
    stale = AutomationRun.objects.filter(
        Q(status=RunStatus.QUEUED, updated_at__lt=now - timedelta(seconds=QUEUED_STALE_SECONDS))
        | Q(status=RunStatus.RUNNING, updated_at__lt=now - timedelta(seconds=RUN_STALE_SECONDS))
    ).values_list("pk", flat=True)[:SCHEDULE_BATCH]
    count = 0
    for run_id in stale:
        from plane.automation.tasks import execute_automation_run

        execute_automation_run.delay(str(run_id))
        count += 1
    return count


def dispatch_and_queue(event: dict) -> int:
    runs = dispatch(event)
    for run in runs:
        _queue_execution(run)
    return len(runs)


# --------------------------------------------------------------------------- execution


def _finish(run: AutomationRun, status: str, error: str = "") -> AutomationRun:
    run.status = status
    run.error = error[:2000]
    run.finished_at = timezone.now()
    run.save(update_fields=["status", "error", "finished_at", "updated_at"])
    AutomationRule.objects.filter(pk=run.rule_id).update(last_run_at=run.finished_at)
    return run


def _issue_for(rule: AutomationRule, issue_id):
    from plane.db.models import Issue

    if not issue_id:
        return None
    queryset = Issue.issue_objects.filter(pk=issue_id, workspace_id=rule.workspace_id)
    if rule.project_id:
        queryset = queryset.filter(project_id=rule.project_id)
    return queryset.select_related("project", "workspace", "state").first()


def _message(error: Exception) -> str:
    if isinstance(error, ConfigError):
        return "; ".join(f"{key}: {value}" if key else value for key, value in error.errors.items())
    return str(error) or error.__class__.__name__


def _workspace_zone(rule: AutomationRule) -> str:
    return getattr(rule.workspace, "timezone", None) or "UTC"


def _resolve_actions(rule: AutomationRule, stored_actions) -> list[dict]:
    return [action if isinstance(action, dict) else {} for action in stored_actions or []]


def execute(run_id) -> AutomationRun | None:
    """Carry out a queued run. Raises RetryLater when an action failed in a way worth trying again."""
    with transaction.atomic():
        run = AutomationRun.objects.select_for_update().filter(pk=run_id).first()
        # A waiting run has done all its actions; only its agent tasks' outcomes change it now.
        if run is None or run.is_finished or run.status == RunStatus.WAITING:
            return run
        # Another worker is on it (a duplicate delivery); a run left RUNNING longer than a run may take is resumed.
        if run.status == RunStatus.RUNNING and run.updated_at > timezone.now() - timedelta(seconds=RUN_STALE_SECONDS):
            return run
        if run.attempts >= MAX_ATTEMPTS:
            return _finish(run, RunStatus.FAILED, run.error or "Gave up after repeated failures.")
        run.status = RunStatus.RUNNING
        run.attempts += 1
        run.started_at = run.started_at or timezone.now()
        run.save(update_fields=["status", "attempts", "started_at", "updated_at"])

    rule = AutomationRule.objects.filter(pk=run.rule_id).select_related("workspace", "project", "owner").first()
    if rule is None:
        return _finish(run, RunStatus.SKIPPED, "The rule was deleted.")
    event = run.event or {}
    if not rule.enabled and event.get("kind") != MANUAL:
        return _finish(run, RunStatus.SKIPPED, "The rule was switched off.")
    if rule.project_id and (rule.project.deleted_at or rule.project.archived_at):
        return _finish(run, RunStatus.SKIPPED, "The rule's project was archived or deleted.")
    spec = run.definition or definition(rule)

    issue = None
    if event.get("issue_id"):
        issue = _issue_for(rule, event["issue_id"])
        if issue is None:
            return _finish(
                run,
                RunStatus.SKIPPED,
                "The work item is no longer available (deleted, archived, a draft, in intake or moved).",
            )

    if run.conditions_matched is None:
        values = conditions_module.snapshot(issue, event, rule)
        matched, results = conditions_module.evaluate(spec.get("conditions") or {}, values, _workspace_zone(rule))
        run.conditions_matched = matched
        run.condition_results = _json_safe(results)
        run.save(update_fields=["conditions_matched", "condition_results", "updated_at"])
        if not matched:
            return _finish(run, RunStatus.NOT_MATCHED)

    ctx = ActionContext(
        rule=rule,
        event=event,
        issue=issue,
        run=run,
        bot=automation_bot(rule.workspace),
        depth=run.depth,
        origin=_origin(),
    )
    scope = runtime_scope(rule)
    results = {item["index"]: item for item in run.action_results or [] if isinstance(item, dict) and "index" in item}
    failed = None
    for index, action in enumerate(_resolve_actions(rule, spec.get("actions"))):
        kind = action.get("type")
        previous = results.get(index)
        if previous and previous.get("status") == "succeeded":
            ctx.outputs[index] = previous.get("detail") or {}
            _restore_issue(ctx, previous)
            continue
        entry = {"index": index, "type": kind, "status": "failed", "detail": {}, "error": ""}
        if failed is not None:
            entry.update(status="skipped", error="An earlier action failed.")
            results[index] = entry
            continue
        action_type = ACTIONS.get(kind)
        ctx.action_index = index
        try:
            if action_type is None:
                raise ActionFailed(f"Unknown action '{kind}'.")
            config = action_type.validate(action.get("config") or {}, scope)
            if action_type.needs_work_item_for(config) and ctx.issue is None:
                raise ActionFailed("This action needs a work item, and the run has none.")
            with transaction.atomic(), impersonate(ctx.bot):
                detail = action_type.run(ctx, config) or {}
                done = {**entry, "status": "succeeded", "detail": _json_safe(detail)}
                # Logged in the action's own transaction: a worker lost between the two would otherwise leave a done
                # action unlogged, and the recovered run would do it again.
                results[index] = done
                run.action_results = [results[key] for key in sorted(results)]
                run.save(update_fields=["action_results", "updated_at"])
            entry = done
            ctx.outputs[index] = entry["detail"]
            _restore_issue(ctx, entry)
        except RetryableActionError as error:
            entry["error"] = _message(error)
            results[index] = entry
            run.action_results = [results[key] for key in sorted(results)]
            if run.attempts < MAX_ATTEMPTS:
                run.status = RunStatus.QUEUED
                run.error = f"Retrying: {entry['error']}"[:2000]
                run.save(update_fields=["action_results", "status", "error", "updated_at"])
                raise RetryLater(countdown=30 * (2 ** (run.attempts - 1)))
            failed = index
        except (ActionFailed, ConfigError) as error:
            entry["error"] = _message(error)
            failed = index
        except (OperationalError, InterfaceError):
            # The database, not the action: nothing of this action was kept; the task tries the run again.
            raise
        except Exception as error:  # an action's bug must not leave the run hanging
            log_exception(error)
            entry["error"] = "The action failed unexpectedly."
            failed = index
        results[index] = entry
        run.action_results = [results[key] for key in sorted(results)]
        run.save(update_fields=["action_results", "updated_at"])

    run.action_results = [results[key] for key in sorted(results)]
    run.save(update_fields=["action_results", "updated_at"])
    pending = [
        entry
        for _, entry in sorted(results.items())
        if entry.get("status") == "succeeded" and (entry.get("detail") or {}).get("pending")
    ]
    if failed is not None:
        run = _finish(run, RunStatus.FAILED, f"Action {failed + 1} ({results[failed]['type']}) failed.")
    elif pending:
        run = _wait(run)
    else:
        run = _finish(run, RunStatus.SUCCEEDED)
    # Work an action left going starts only now that the run is saved as done or waiting (`ActionType.after_run`).
    for entry in pending:
        action_type = ACTIONS.get(entry.get("type"))
        if action_type is None:
            continue
        try:
            action_type.after_run(run, entry)
        except Exception as error:
            log_exception(error)
    return run


def _wait(run: AutomationRun) -> AutomationRun:
    run.status = RunStatus.WAITING
    run.error = ""
    run.save(update_fields=["status", "error", "updated_at"])
    AutomationRule.objects.filter(pk=run.rule_id).update(last_run_at=timezone.now())
    return run


def _restore_issue(ctx: ActionContext, entry: dict) -> None:
    """After create_work_item, later actions act on the new work item."""
    from plane.db.models import Issue

    created = (entry.get("detail") or {}).get("work_item_id")
    action_type = ACTIONS.get(entry.get("type"))
    if created and action_type is not None and action_type.provides_work_item and ctx.issue is None:
        ctx.issue = Issue.issue_objects.filter(pk=created).select_related("project", "workspace", "state").first()


def release(run_id) -> None:
    """Put a run its worker had to drop (the database blinked) back in the queue for the task's retry. Never raises:
    if the database is still away, the lost-run recovery picks the run up later."""
    try:
        AutomationRun.objects.filter(pk=run_id, status=RunStatus.RUNNING).update(
            status=RunStatus.QUEUED, updated_at=timezone.now()
        )
    except Exception as error:
        log_exception(error)


def fail_timed_out(run_id, message="The run took too long and was stopped.") -> None:
    run = AutomationRun.objects.filter(pk=run_id).first()
    if run is not None and not run.is_finished:
        _finish(run, RunStatus.FAILED, message)


def _json_safe(value):
    import json

    from django.core.serializers.json import DjangoJSONEncoder

    return json.loads(json.dumps(value, cls=DjangoJSONEncoder))


# --------------------------------------------------------------------------- dry run


def dry_run(rule: AutomationRule, issue=None, event: dict | None = None, actor=None) -> dict:
    """What the rule would do now on `issue`, changing nothing: whether the trigger matches `event` (if given), each
    comparison, and each action's plan or the reason it would fail."""
    event = event or {
        "id": "dry-run",
        "kind": MANUAL,
        "workspace_id": str(rule.workspace_id),
        "project_id": str(issue.project_id) if issue is not None else None,
        "issue_id": str(issue.id) if issue is not None else None,
        # The person testing stands in for whoever would make the change.
        "actor_id": str(actor.id) if actor is not None else None,
        "changes": [],
        "automation": None,
    }
    trigger = TRIGGERS.get(rule.trigger_type)
    trigger_matched = None
    if event.get("kind") not in (MANUAL, "dry-run") and trigger is not None:
        trigger_matched = event.get("kind") in trigger.events and trigger.matches(rule.trigger_config or {}, event)
    values = conditions_module.snapshot(issue, event, rule)
    matched, results = conditions_module.evaluate(rule.conditions or {}, values, _workspace_zone(rule))
    ctx = ActionContext(rule=rule, event=event, issue=issue, dry_run=True, origin=_origin())
    scope = runtime_scope(rule)
    planned = []
    has_item = issue is not None
    for index, action in enumerate(_resolve_actions(rule, rule.actions)):
        kind = action.get("type")
        action_type = ACTIONS.get(kind)
        entry = {"index": index, "type": kind, "valid": False, "plan": "", "error": ""}
        ctx.action_index = index
        try:
            if action_type is None:
                raise ActionFailed(f"Unknown action '{kind}'.")
            config = action_type.validate(action.get("config") or {}, scope)
            if action_type.needs_work_item_for(config) and not has_item:
                raise ActionFailed("This action needs a work item: choose one to test with.")
            entry["plan"] = action_type.plan(ctx, config)
            entry["valid"] = True
            has_item = has_item or action_type.provides_work_item
        except (ActionFailed, ConfigError) as error:
            entry["error"] = _message(error)
        except Exception as error:
            log_exception(error)
            entry["error"] = "The action could not be checked."
        planned.append(entry)
    return _json_safe(
        {
            "trigger_matched": trigger_matched,
            "conditions_matched": matched,
            "condition_results": results,
            "actions": planned,
            "would_run": matched and trigger_matched is not False and all(entry["valid"] for entry in planned),
        }
    )


# --------------------------------------------------------------------------- retention


def purge_runs(now=None) -> int:
    days = int(getattr(settings, "AUTOMATION_RUN_RETENTION_DAYS", 30) or 30)
    cutoff = (now or timezone.now()) - timedelta(days=days)
    deleted, _ = AutomationRun.all_objects.filter(created_at__lt=cutoff).delete()
    return deleted
