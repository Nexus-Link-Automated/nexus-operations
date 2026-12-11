# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Policies in and out, and timers out (with each clock's status, due time and time left)."""

from __future__ import annotations

from django.db import transaction
from django.db.models import Max
from django.utils import timezone
from rest_framework import serializers

from plane.sla import clock
from plane.sla.exceptions import Invalid
from plane.sla.models import METRICS, Metric, SLAPolicy, SLATimer
from plane.sla.policies import (
    MAX_TARGET_MINUTES,
    calendar_for,
    clean_calendar,
    clean_escalation,
    clean_match,
    clean_pause_states,
)

POLICY_FIELDS = (
    "name",
    "description",
    "enabled",
    "match",
    "first_response_minutes",
    "resolution_minutes",
    "use_business_hours",
    "timezone",
    "business_hours",
    "holidays",
    "pause_states",
    "warning_percent",
    "escalation",
)
# Changing these changes which timers the policy has or their arithmetic: the version goes up and open timers are
# replayed. The rest (name, description, escalation) do not.
COMPUTED_FIELDS = set(POLICY_FIELDS) - {"name", "description", "escalation"}


class PolicyWriteSerializer(serializers.Serializer):
    name = serializers.CharField(max_length=255)
    description = serializers.CharField(allow_blank=True, required=False, max_length=5000)
    enabled = serializers.BooleanField(required=False)
    match = serializers.JSONField(required=False)
    first_response_minutes = serializers.IntegerField(
        required=False, allow_null=True, min_value=1, max_value=MAX_TARGET_MINUTES
    )
    resolution_minutes = serializers.IntegerField(
        required=False, allow_null=True, min_value=1, max_value=MAX_TARGET_MINUTES
    )
    use_business_hours = serializers.BooleanField(required=False)
    timezone = serializers.CharField(required=False, max_length=64)
    business_hours = serializers.JSONField(required=False)
    holidays = serializers.JSONField(required=False)
    pause_states = serializers.JSONField(required=False)
    warning_percent = serializers.IntegerField(required=False, min_value=1, max_value=99)
    escalation = serializers.JSONField(required=False)


def save_policy(workspace, user, data: dict, policy: SLAPolicy | None = None) -> SLAPolicy:
    """Create (`policy` None) or change a policy from validated `data`. Raises Invalid naming each wrong field."""
    from plane.sla.services import queue_recompute

    errors: dict = {}
    current = {field: getattr(policy, field) for field in POLICY_FIELDS} if policy is not None else {}
    merged = {**current, **data}
    cleaned = dict(data)
    if "match" in data:
        cleaned["match"] = clean_match(data["match"], workspace, errors)
    if "pause_states" in data:
        cleaned["pause_states"] = clean_pause_states(data["pause_states"], workspace, errors)
    if "escalation" in data:
        raw = data["escalation"]
        if isinstance(raw, dict) and policy is not None:
            # A partial change keeps the rest of the stored escalation.
            raw = {**(policy.escalation or {}), **raw}
        cleaned["escalation"] = clean_escalation(raw, workspace, user, errors)
    if {"use_business_hours", "timezone", "business_hours", "holidays"} & set(data):
        clean_calendar(merged, errors)
    if not merged.get("first_response_minutes") and not merged.get("resolution_minutes"):
        errors["first_response_minutes"] = "Give a first response target, a resolution target, or both."
    if errors:
        raise Invalid("The SLA policy is not valid.", errors=errors)

    with transaction.atomic():
        if policy is None:
            last = SLAPolicy.objects.filter(workspace=workspace).aggregate(last=Max("sort_order"))["last"]
            policy = SLAPolicy(workspace=workspace, sort_order=(last or 0) + 1000)
            changed = set(cleaned)
            creating = True
        else:
            changed = {field for field, value in cleaned.items() if getattr(policy, field) != value}
            creating = False
        for field, value in cleaned.items():
            setattr(policy, field, value)
        if not creating and changed & COMPUTED_FIELDS:
            policy.version += 1
        policy.save()
        if "name" in changed and not creating:
            SLATimer.objects.filter(policy=policy).update(policy_name=policy.name)
        if creating or changed & COMPUTED_FIELDS:
            queue_recompute(workspace.id)
    return policy


def reorder_policies(workspace, policy_ids: list[str]) -> list[SLAPolicy]:
    from plane.sla.services import queue_recompute

    policies = {str(policy.id): policy for policy in SLAPolicy.objects.filter(workspace=workspace)}
    if set(policy_ids) != set(policies) or len(policy_ids) != len(set(policy_ids)):
        raise Invalid(
            "Give every policy of the workspace exactly once, in the new order.",
            errors={"policy_ids": "Give every policy of the workspace exactly once."},
        )
    with transaction.atomic():
        for index, policy_id in enumerate(policy_ids):
            policy = policies[policy_id]
            order = float((index + 1) * 1000)
            if policy.sort_order != order:
                policy.sort_order = order
                policy.version += 1
                policy.save(update_fields=["sort_order", "version", "updated_at"])
        queue_recompute(workspace.id)
    return [policies[policy_id] for policy_id in policy_ids]


def delete_policy(policy: SLAPolicy) -> None:
    from plane.sla.services import queue_recompute

    with transaction.atomic():
        workspace_id = policy.workspace_id
        policy.delete(soft=False)
        queue_recompute(workspace_id)


class PolicySerializer(serializers.ModelSerializer):
    class Meta:
        model = SLAPolicy
        fields = ("id", "sort_order", "version", "created_at", "updated_at", *POLICY_FIELDS)
        read_only_fields = fields


# --------------------------------------------------------------------------- timers


def _seconds(value):
    return int(value.total_seconds()) if value is not None else None


def _iso(value):
    return value.isoformat() if value is not None else None


def clock_data(timer: SLATimer, metric, now, calendar) -> dict:
    target = timer.get(metric, "target")
    left = clock.remaining(timer, metric, now, calendar) if timer.policy_id else None
    return {
        "status": clock.metric_status(timer, metric, now),
        "target_minutes": int(target.total_seconds() // 60) if target is not None else None,
        "elapsed_seconds": _seconds(clock.elapsed_now(timer, metric, now, calendar)),
        "remaining_seconds": _seconds(left),
        "due_at": _iso(timer.get(metric, "due_at")),
        "warn_at": _iso(timer.get(metric, "warn_at")),
        "stopped_at": _iso(timer.get(metric, "stopped_at")),
        "warned_at": _iso(timer.get(metric, "warned_at")),
        "breached_at": _iso(timer.get(metric, "breached_at")),
    }


def timer_data(timer: SLATimer, *, show_customer: bool, visible_projects=None, now=None, events=None) -> dict:
    """A timer as the API shows it. `visible_projects` (None: all) limits which work items are named."""
    now = now or timezone.now()
    calendar = calendar_for(timer.policy) if timer.policy_id and timer.policy is not None else None
    from plane.sla.calendar import ALWAYS

    calendar = calendar or ALWAYS
    issue = timer.issue
    work_item = None
    if issue is not None and (visible_projects is None or str(issue.project_id) in visible_projects):
        work_item = {
            "id": str(issue.id),
            "project_id": str(issue.project_id),
            "key": f"{issue.project.identifier}-{issue.sequence_id}",
            "name": issue.name,
        }
    data = {
        "id": str(timer.id),
        "status": clock.overall_status(timer, now),
        "paused": timer.paused,
        "closed": timer.closed,
        "reopened_count": timer.reopened_count,
        "started_at": _iso(timer.started_at),
        "policy": {"id": str(timer.policy_id), "name": timer.policy_name} if timer.policy_id else None,
        "policy_name": timer.policy_name,
        "work_item": work_item,
        "customer": {"id": str(timer.customer_id), "name": timer.customer.name} if show_customer else None,
        "customer_request": (
            {"id": str(timer.customer_request_id), "name": timer.customer_request.name} if show_customer else None
        ),
        Metric.FIRST_RESPONSE.value: clock_data(timer, Metric.FIRST_RESPONSE, now, calendar),
        Metric.RESOLUTION.value: clock_data(timer, Metric.RESOLUTION, now, calendar),
        "updated_at": _iso(timer.updated_at),
    }
    if events is not None:
        data["events"] = [
            {
                "id": str(event.id),
                "metric": event.metric,
                "kind": event.kind,
                "crossed_at": _iso(event.crossed_at),
                "silent": event.silent,
                "escalated_at": _iso(event.escalated_at),
                "escalation_result": event.escalation_result,
            }
            for event in events
        ]
    return data


__all__ = [
    "METRICS",
    "PolicySerializer",
    "PolicyWriteSerializer",
    "clock_data",
    "delete_policy",
    "reorder_policies",
    "save_policy",
    "timer_data",
]
