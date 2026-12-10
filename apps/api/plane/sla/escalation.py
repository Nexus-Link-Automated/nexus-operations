# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""What a warning or breach sets off once it is recorded (`emit`):

1. The automation event `sla.warning` / `sla.breached`, for rules with the `sla_warning` / `sla_breached` triggers
   (reassign, change priority, comment, post, ...), when the workspace has such a rule.
2. The policy's default escalation, which needs no rules (`policy.escalation`): a post in a Messages channel
   (`channel_id`) and an inbox notification to each assignee of the primary work item (`notify_assignees`), for
   warnings (`on_warning`) and breaches (`on_breach`).

Each `SLAEvent` is escalated once: the row is locked and `escalated_at` set in the same transaction.

The channel post is an automatic message like an automation rule's (`plane.automation.actions.notify`): readers who
cannot see its work item read only that an SLA alert was posted about a work item. Neither the post nor the
notification names the customer or the request (customer data is for workspace admins).
"""

from __future__ import annotations

import html
from datetime import timedelta

from django.db import transaction
from django.utils import timezone

from plane.sla import clock
from plane.sla.models import Metric, SLAEvent, SLAEventKind
from plane.sla.policies import calendar_for
from plane.utils.exception_logger import log_exception

KIND_EVENT = {SLAEventKind.WARNING: "sla.warning", SLAEventKind.BREACHED: "sla.breached"}
METRIC_LABEL = {Metric.FIRST_RESPONSE: "first response", Metric.RESOLUTION: "resolution"}
NOTIFICATION_SENDER = "in_app:sla"
GENERIC = "<p>An SLA alert was posted about a work item.</p>"


def duration_text(value: timedelta | None) -> str:
    """`1d 2h`, `3h 05m`, `12m`: open time, rounded down to the minute."""
    if value is None:
        return ""
    minutes = max(int(value.total_seconds() // 60), 0)
    days, rest = divmod(minutes, 24 * 60)
    hours, minutes = divmod(rest, 60)
    if days:
        return f"{days}d {hours}h"
    if hours:
        return f"{hours}h {minutes:02d}m"
    return f"{minutes}m"


def local_text(instant, policy) -> str:
    if instant is None:
        return ""
    from plane.sla.calendar import CalendarError, zone

    try:
        tz = zone(policy.timezone or "UTC") if policy is not None else zone("UTC")
    except CalendarError:
        tz = zone("UTC")
    return instant.astimezone(tz).strftime("%Y-%m-%d %H:%M %Z")


def details(event: SLAEvent, now=None) -> dict:
    """What templates and messages say about the event (`sla.*` variables)."""
    timer, policy = event.timer, event.policy
    now = now or timezone.now()
    calendar = calendar_for(policy) if policy is not None else None
    left = clock.remaining(timer, event.metric, now, calendar) if calendar is not None else None
    due_at = timer.get(event.metric, "due_at") or timer.get(event.metric, "breached_at")
    target = timer.get(event.metric, "target")
    return {
        "timer_id": str(timer.id),
        "event_id": str(event.id),
        "policy_id": str(policy.id) if policy is not None else None,
        "policy_name": policy.name if policy is not None else timer.policy_name,
        "metric": event.metric,
        "metric_label": METRIC_LABEL.get(event.metric, event.metric),
        "kind": event.kind,
        "target_minutes": int(target.total_seconds() // 60) if target else None,
        "crossed_at": event.crossed_at.isoformat(),
        "due_at": due_at.isoformat() if due_at else None,
        "due_local": local_text(due_at, policy),
        "time_left": duration_text(left) if left is not None and left > timedelta(0) else "0m",
        "overdue_by": duration_text(-left) if left is not None and left < timedelta(0) else "",
    }


def automation_event(event: SLAEvent) -> dict:
    """The automation event. It carries ids, not the customer's or request's names: automation run logs show the
    event to members, and customer data is for workspace admins. Workspace rules get the names as template
    variables (`plane.automation.templates`)."""
    timer = event.timer
    request = timer.customer_request
    return {
        "id": f"sla:{event.id}",
        "kind": KIND_EVENT[event.kind],
        "workspace_id": str(timer.workspace_id),
        "project_id": str(timer.project_id) if timer.project_id else None,
        "issue_id": str(timer.issue_id) if timer.issue_id else None,
        "actor_id": None,
        "changes": [],
        "customer_request": {"id": str(request.id), "customer_id": str(request.customer_id)},
        "customer": {"id": str(timer.customer_id)},
        "sla": details(event),
        "automation": None,
        "at": event.crossed_at.isoformat(),
    }


def summary(event: SLAEvent, data: dict) -> str:
    """The channel post's and the inbox notification's text. No customer or request names: their readers are
    project members (and, without a work item, everyone in the channel), and customer data is for workspace
    admins, who find the request in the SLA timers."""
    timer = event.timer
    issue = timer.issue
    subject = (
        f"work item {issue.project.identifier}-{issue.sequence_id} ({issue.name})"
        if issue is not None
        else "a customer request with no work item yet"
    )
    what = f"{data['metric_label']} on {subject}"
    if event.kind == SLAEventKind.WARNING:
        return f"SLA warning: {what} is due in {data['time_left']} of business time ({data['due_local']})."
    overdue = f", overdue by {data['overdue_by']}" if data.get("overdue_by") else ""
    return f"SLA breached: {what} was due {data['due_local']}{overdue}."


def _post(event: SLAEvent, channel_id, text: str, policy_name: str) -> str | None:
    from plane.chat.events import EventType, message_event, publish_on_commit
    from plane.chat.models import Channel, Message, MessageReference, MessageSystemEvent
    from plane.chat.models.channel import NAMED_KINDS

    channel = Channel.objects.filter(
        pk=channel_id, workspace_id=event.workspace_id, kind__in=NAMED_KINDS, archived_at__isnull=True
    ).first()
    if channel is None:
        return None
    issue = event.timer.issue
    body = f"<p>{html.escape(text)}</p><p><em>SLA policy: {html.escape(policy_name)}</em></p>"
    message = Message.objects.create(
        channel=channel,
        system_event=MessageSystemEvent.AUTOMATION,
        body_html=GENERIC if issue is not None else body,
        system_data={
            "sla_event": str(event.id),
            "rule_name": f"SLA: {policy_name}",
            "issue": str(issue.id) if issue is not None else None,
            "html": body,
        },
    )
    if issue is not None:
        MessageReference.objects.create(workspace_id=message.workspace_id, message=message, issue_id=issue.id)
    publish_on_commit(message_event(EventType.MESSAGE_CREATED, message))
    return str(message.id)


def _notify_assignees(event: SLAEvent, text: str) -> list[str]:
    from plane.db.models import IssueAssignee, Notification, ProjectMember

    issue = event.timer.issue
    if issue is None:
        return []
    assignees = IssueAssignee.objects.filter(issue=issue, assignee__is_active=True, assignee__is_bot=False).values_list(
        "assignee_id", flat=True
    )
    members = set(
        ProjectMember.objects.filter(project_id=issue.project_id, member_id__in=assignees, is_active=True).values_list(
            "member_id", flat=True
        )
    )
    receivers = [pk for pk in assignees if pk in members]
    state = issue.state
    Notification.objects.bulk_create(
        [
            Notification(
                workspace_id=issue.workspace_id,
                project_id=issue.project_id,
                entity_identifier=issue.id,
                entity_name="issue",
                title=text,
                sender=NOTIFICATION_SENDER,
                triggered_by_id=None,
                receiver_id=receiver,
                data={
                    "issue": {
                        "id": str(issue.id),
                        "name": issue.name,
                        "identifier": issue.project.identifier,
                        "sequence_id": issue.sequence_id,
                        "state_name": state.name if state else "",
                        "state_group": state.group if state else "",
                    },
                    "issue_activity": {
                        "id": str(event.id),
                        "verb": event.kind,
                        "field": "sla",
                        "actor": None,
                        "new_value": text,
                        "old_value": "",
                        "old_identifier": None,
                        "new_identifier": None,
                        "issue_comment": None,
                    },
                },
            )
            for receiver in receivers
        ],
        batch_size=100,
    )
    return [str(pk) for pk in receivers]


def escalate(event_id) -> dict | None:
    """The policy's default escalation for one event, once. Returns what it did (None: nothing to do)."""
    with transaction.atomic():
        event = (
            SLAEvent.objects.select_for_update(of=("self",))
            .filter(pk=event_id, escalated_at__isnull=True, silent=False)
            .select_related("timer", "timer__customer_request", "timer__issue__project", "policy")
            .first()
        )
        if event is None:
            return None
        policy = event.policy
        config = (policy.escalation if policy is not None else None) or {}
        result: dict = {}
        wanted = config.get("on_warning", True) if event.kind == SLAEventKind.WARNING else config.get("on_breach", True)
        if policy is not None and wanted:
            text = summary(event, details(event))
            if config.get("channel_id"):
                result["message_id"] = _post(event, config["channel_id"], text, policy.name)
                if result["message_id"] is None:
                    result["channel_error"] = "The channel is archived or gone."
            if config.get("notify_assignees", True):
                result["notified"] = _notify_assignees(event, text)
        else:
            result["skipped"] = True
        event.escalated_at = timezone.now()
        event.escalation_result = result
        event.save(update_fields=["escalated_at", "escalation_result", "updated_at"])
        return result


def emit(event_id) -> None:
    """The automation event (when a rule listens) and the default escalation of one recorded crossing."""
    event = (
        SLAEvent.objects.filter(pk=event_id, silent=False)
        .select_related("timer", "timer__customer_request", "timer__issue__project", "policy")
        .first()
    )
    if event is None:
        return
    try:
        from plane.automation.events import listening
        from plane.automation.tasks import dispatch_automation_event

        payload = automation_event(event)
        if listening(payload["kind"], payload["workspace_id"], payload["project_id"]):
            dispatch_automation_event.delay(payload)
    except Exception as error:
        log_exception(error)
    escalate(event_id)
