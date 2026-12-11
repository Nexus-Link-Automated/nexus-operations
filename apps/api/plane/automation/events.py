# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""The events rules react to, and the one place they are noticed.

Plane records every change to a work item in the `issue_activity` Celery task, however it was made: the web app, the
public API, the MCP server, an agent, the coding agent bot or a rule's own actions. When a run has saved its
activities it calls `queue_work_item_event`, which turns them into one event and, once the run's transaction commits,
hands it to `dispatch_automation_event` (only when the workspace has an enabled rule listening for that kind, so
workspaces without automations cost one indexed query). Customer requests are noticed by a `post_save` receiver
(`plane.automation.signals`). SLA warnings and breaches (`sla.warning`, `sla.breached`) come from `plane.sla`, which
registers their trigger types.

An event is plain JSON:

    {"id": "activity:<uuid>", "kind": "work_item.updated", "workspace_id", "project_id", "issue_id", "actor_id",
     "changes": [{"field", "old", "new", "old_id", "new_id"}], "comment": {"id", "text"},
     "customer_request": {"id", "customer_id"}, "customer": {"id"}, "sla": {...},
     "automation": {"depth", "rule_id", "run_id"} | null, "at"}

GitHub link-back (`plane.coding.linkback`) adds `github.*` kinds with a `github` object instead of `changes`:
`{"repo", "number", "url", "title", "actor", "checks": [names], "review": text}` (what applies to the kind).

`id` is stable for the change it describes (the first activity's id, the comment's id, the work item's id when
created), so a run is recorded once per rule however often the event is delivered. `automation` is set when a rule's
action made the change: the engine uses it for loop protection.

Customer data (a customer's or a request's name and description) is for workspace admins only. The event is stored
in each run, and the run log of a workspace rule is read by every workspace member, so events about a customer
request (`customer_request.created`, the SLA events) carry ids only. `customer_names` looks the names up when an
action or a condition needs them, for workspace rules only (only workspace admins make those). Project rules, which
project admins make, never get them.
"""

import json
import logging

from django.db import transaction
from django.utils import timezone

from plane.utils.exception_logger import log_exception

logger = logging.getLogger(__name__)

WORK_ITEM_CREATED = "work_item.created"
WORK_ITEM_UPDATED = "work_item.updated"
COMMENT_CREATED = "comment.created"
CUSTOMER_REQUEST_CREATED = "customer_request.created"
SCHEDULE = "schedule"
MANUAL = "manual"

# From the GitHub App's webhook (`plane.coding.linkback`).
GITHUB_PR_MERGED = "github.pr_merged"
GITHUB_CHECKS_FAILED = "github.checks_failed"
GITHUB_REVIEW_CHANGES_REQUESTED = "github.review_changes_requested"
GITHUB_ISSUE_OPENED = "github.issue_opened"
GITHUB_KINDS = (GITHUB_PR_MERGED, GITHUB_CHECKS_FAILED, GITHUB_REVIEW_CHANGES_REQUESTED, GITHUB_ISSUE_OPENED)

EVENT_KINDS = (WORK_ITEM_CREATED, WORK_ITEM_UPDATED, COMMENT_CREATED, CUSTOMER_REQUEST_CREATED, *GITHUB_KINDS)

# Event parts that describe a customer, and the keys of theirs anyone who sees the run may read.
CUSTOMER_PARTS = ("customer_request", "customer")
_CUSTOMER_IDS = {"id", "customer_id"}

# Activity fields that are not changes a rule can react to.
_IGNORED_FIELDS = {"comment", "issue", "link", "attachment", "reaction", "vote", "archived_at", None}
_COMMENT_TEXT_MAX = 2000


def _str(value):
    return None if value in (None, "") else str(value)


def _changes(activities) -> list[dict]:
    from plane.db.models import State

    changes = []
    state_ids = set()
    for activity in activities:
        if activity.verb != "updated" or activity.field in _IGNORED_FIELDS:
            continue
        change = {
            "field": activity.field,
            "old": _str(activity.old_value),
            "new": _str(activity.new_value),
            "old_id": _str(activity.old_identifier),
            "new_id": _str(activity.new_identifier),
        }
        if activity.field == "state":
            state_ids.update(filter(None, (change["old_id"], change["new_id"])))
        changes.append(change)
    if state_ids:
        groups = {
            str(pk): group for pk, group in State.all_state_objects.filter(pk__in=state_ids).values_list("pk", "group")
        }
        for change in changes:
            if change["field"] == "state":
                change["old_group"] = groups.get(change["old_id"] or "")
                change["new_group"] = groups.get(change["new_id"] or "")
    return changes


def _plain(html_text: str) -> str:
    from plane.utils.html_processor import strip_tags

    try:
        return strip_tags(html_text or "")[:_COMMENT_TEXT_MAX]
    except Exception:
        return ""


def build_work_item_event(type, activities, issue_id, project_id, workspace_id, actor_id, requested_data, automation):
    """The event for one `issue_activity` run, or None if it is nothing a rule reacts to."""
    base = {
        "workspace_id": str(workspace_id),
        "project_id": str(project_id),
        "issue_id": _str(issue_id),
        "actor_id": _str(actor_id),
        "automation": automation if isinstance(automation, dict) else None,
        "at": timezone.now().isoformat(),
    }
    if not issue_id:
        return None
    if type == "issue.activity.created":
        return {**base, "id": f"created:{issue_id}", "kind": WORK_ITEM_CREATED, "changes": []}
    if type == "issue.activity.updated":
        changes = _changes(activities)
        if not changes:
            return None
        first = min(activities, key=lambda activity: str(activity.pk))
        return {**base, "id": f"activity:{first.pk}", "kind": WORK_ITEM_UPDATED, "changes": changes}
    if type == "comment.activity.created":
        try:
            data = json.loads(requested_data) if isinstance(requested_data, str) else (requested_data or {})
        except ValueError:
            data = {}
        comment_id = _str(data.get("id"))
        created = [a for a in activities if a.field == "comment"]
        if not comment_id and created and created[0].issue_comment_id:
            comment_id = _str(created[0].issue_comment_id)
        # The public API's comment POST sends no id: the activity it saved names the change instead.
        event_id = f"comment:{comment_id}" if comment_id else (f"activity:{created[0].pk}" if created else None)
        if not event_id:
            return None
        return {
            **base,
            "id": event_id,
            "kind": COMMENT_CREATED,
            "changes": [],
            "comment": {"id": comment_id, "text": _plain(data.get("comment_html", ""))},
        }
    return None


def listening(kind: str, workspace_id, project_id=None) -> bool:
    """Whether an enabled rule in the workspace (this project's, or a workspace rule) listens for `kind`."""
    from django.db.models import Q

    from plane.automation.models import AutomationRule
    from plane.automation import triggers  # noqa: F401  (registers the trigger types)
    from plane.automation.registry import TRIGGERS

    trigger_types = [key for key, trigger in TRIGGERS.items() if kind in trigger.events]
    scope = Q(project__isnull=True)
    if project_id:
        scope |= Q(project_id=project_id)
    return AutomationRule.objects.filter(
        scope, workspace_id=workspace_id, enabled=True, trigger_type__in=trigger_types
    ).exists()


def _queue(event: dict) -> None:
    def send():
        from plane.automation.tasks import dispatch_automation_event

        try:
            dispatch_automation_event.delay(event)
        except Exception as error:
            log_exception(error)

    transaction.on_commit(send)


def queue_work_item_event(
    type, activities, issue_id, project_id, workspace_id, actor_id, requested_data=None, automation=None
) -> None:
    """Called by `issue_activity` once it has saved a run's activities. Never raises."""
    try:
        event = build_work_item_event(
            type, activities, issue_id, project_id, workspace_id, actor_id, requested_data, automation
        )
        if event is None or not listening(event["kind"], workspace_id, project_id):
            return
        _queue(event)
    except Exception as error:
        log_exception(error)


def queue_customer_request_event(customer_request) -> None:
    """Called when a customer request is created. Never raises."""
    try:
        if not listening(CUSTOMER_REQUEST_CREATED, customer_request.workspace_id):
            return
        from crum import get_current_user

        user = get_current_user()
        _queue(
            {
                "id": f"customer_request:{customer_request.pk}",
                "kind": CUSTOMER_REQUEST_CREATED,
                "workspace_id": str(customer_request.workspace_id),
                "project_id": None,
                "issue_id": None,
                "actor_id": _str(getattr(user, "pk", None)) if user and user.is_authenticated else None,
                "changes": [],
                # Ids only: see the module's docstring.
                "customer_request": {
                    "id": str(customer_request.pk),
                    "customer_id": str(customer_request.customer_id),
                },
                "automation": None,
                "at": timezone.now().isoformat(),
            }
        )
    except Exception as error:
        log_exception(error)


def queue_github_event(kind: str, event_id: str, workspace_id, project_id, issue_id, actor_id, github: dict) -> None:
    """Called by the GitHub link-back once it has acted on a delivery. Never raises."""
    try:
        if kind not in GITHUB_KINDS or not listening(kind, workspace_id, project_id):
            return
        _queue(
            {
                "id": str(event_id)[:128],
                "kind": kind,
                "workspace_id": str(workspace_id),
                "project_id": _str(project_id),
                "issue_id": _str(issue_id),
                "actor_id": _str(actor_id),
                "changes": [],
                "github": github,
                "automation": None,
                "at": timezone.now().isoformat(),
            }
        )
    except Exception as error:
        log_exception(error)


# --------------------------------------------------------------------------- customer data


def has_customer_data(event) -> bool:
    return isinstance(event, dict) and any(isinstance(event.get(part), dict) for part in CUSTOMER_PARTS)


def without_customer_data(event) -> dict:
    """The event as a reader who is not a workspace admin sees it: customer parts cut down to their ids. Events are
    stored with ids only; this also covers runs recorded before that and any part added later."""
    shown = dict(event or {})
    for part in CUSTOMER_PARTS:
        if isinstance(shown.get(part), dict):
            shown[part] = {key: value for key, value in shown[part].items() if key in _CUSTOMER_IDS}
    return shown


def customer_names(rule, event) -> tuple[str, str]:
    """The customer request's and its customer's names for `rule`, or empty strings.

    Only a workspace rule (made and changed by workspace admins, who may see customers) gets them. A project rule is
    made by project admins, who may not, so its templates render the names as nothing and its conditions cannot
    name them (`services.check_definition`)."""
    from plane.nexus.models import CustomerRequest

    request_id = ((event or {}).get("customer_request") or {}).get("id")
    if rule is None or rule.project_id is not None or not request_id:
        return "", ""
    row = (
        CustomerRequest.all_objects.filter(pk=request_id, workspace_id=rule.workspace_id)
        .values_list("name", "customer__name")
        .first()
    )
    return (row[0] or "", row[1] or "") if row else ("", "")
