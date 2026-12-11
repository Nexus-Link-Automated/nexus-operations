# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Checking a policy's fields, and which policy applies to a customer request.

Match conditions (each one given must hold; a request matches a policy with no conditions):

- `customer_ids`: the request's customer is one of them.
- `customer_properties`: `[{"property_id", "values": [...]}]`; for each, one of the customer's values of that
  property equals one of `values` (case-insensitive; an option property matches by option id or option name).
- `priorities`: the primary work item's priority is one of them (a request with no work item yet has none, so it
  does not match until one is linked).
- `project_ids`: the primary work item is in one of them (likewise).

Pause states: `[{"state_id"}]` (one project's state) or `[{"name", "group"}]` (any project's state with that name,
case-insensitive, and that group if given).
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass, field
from functools import lru_cache

from plane.sla.calendar import Calendar, CalendarError

PRIORITIES = ("none", "low", "medium", "high", "urgent")
STATE_GROUPS = ("backlog", "unstarted", "started", "completed", "cancelled", "triage")
CLOSED_GROUPS = ("completed", "cancelled")
MAX_TARGET_MINUTES = 366 * 24 * 60
MAX_LIST = 100
MAX_PAUSE_STATES = 50
MAX_PROPERTY_CONDITIONS = 10


class PolicyError(ValueError):
    """`errors` maps a field (`match.priorities`, `business_hours`) to what is wrong."""

    def __init__(self, errors: dict):
        super().__init__("; ".join(f"{key}: {value}" for key, value in errors.items()))
        self.errors = errors


def _uuid(value) -> str | None:
    try:
        return str(uuid.UUID(str(value)))
    except (TypeError, ValueError, AttributeError):
        return None


def _uuids(value, where, errors) -> list[str]:
    if not isinstance(value, list) or len(value) > MAX_LIST:
        errors[where] = f"Give a list of up to {MAX_LIST} ids."
        return []
    ids = [_uuid(item) for item in value]
    if None in ids:
        errors[where] = "Each item must be an id."
        return []
    return list(dict.fromkeys(ids))


def clean_match(match, workspace, errors: dict) -> dict:
    from plane.db.models import Project
    from plane.nexus.models import Customer, CustomerProperty

    if match in (None, ""):
        return {}
    if not isinstance(match, dict):
        errors["match"] = "Give an object."
        return {}
    unknown = set(match) - {"customer_ids", "customer_properties", "priorities", "project_ids"}
    if unknown:
        errors["match"] = f"Unknown condition(s): {', '.join(sorted(unknown))}."
        return {}
    cleaned: dict = {}
    if match.get("customer_ids"):
        ids = _uuids(match["customer_ids"], "match.customer_ids", errors)
        found = {
            str(pk) for pk in Customer.objects.filter(workspace=workspace, pk__in=ids).values_list("pk", flat=True)
        }
        if ids and set(ids) - found:
            errors["match.customer_ids"] = "Not customers of this workspace."
        cleaned["customer_ids"] = ids
    if match.get("customer_properties"):
        conditions = match["customer_properties"]
        if not isinstance(conditions, list) or len(conditions) > MAX_PROPERTY_CONDITIONS:
            errors["match.customer_properties"] = f"Give a list of up to {MAX_PROPERTY_CONDITIONS} conditions."
        else:
            cleaned["customer_properties"] = []
            for index, condition in enumerate(conditions):
                where = f"match.customer_properties[{index}]"
                if not isinstance(condition, dict) or set(condition) != {"property_id", "values"}:
                    errors[where] = "Give {property_id, values}."
                    continue
                property_id = _uuid(condition["property_id"])
                if (
                    property_id is None
                    or not CustomerProperty.objects.filter(workspace=workspace, pk=property_id).exists()
                ):
                    errors[f"{where}.property_id"] = "Not a customer property of this workspace."
                    continue
                values = condition["values"]
                if (
                    not isinstance(values, list)
                    or not values
                    or len(values) > MAX_LIST
                    or not all(isinstance(value, str) and 0 < len(value.strip()) <= 255 for value in values)
                ):
                    errors[f"{where}.values"] = f"Give 1 to {MAX_LIST} values of up to 255 characters."
                    continue
                cleaned["customer_properties"].append(
                    {"property_id": property_id, "values": list(dict.fromkeys(value.strip() for value in values))}
                )
    if match.get("priorities"):
        priorities = match["priorities"]
        if not isinstance(priorities, list) or not all(item in PRIORITIES for item in priorities):
            errors["match.priorities"] = f"Give priorities from {', '.join(PRIORITIES)}."
        else:
            cleaned["priorities"] = list(dict.fromkeys(priorities))
    if match.get("project_ids"):
        ids = _uuids(match["project_ids"], "match.project_ids", errors)
        found = {str(pk) for pk in Project.objects.filter(workspace=workspace, pk__in=ids).values_list("pk", flat=True)}
        if ids and set(ids) - found:
            errors["match.project_ids"] = "Not projects of this workspace."
        cleaned["project_ids"] = ids
    return cleaned


def clean_pause_states(pause_states, workspace, errors: dict) -> list:
    from plane.db.models import State

    if pause_states in (None, ""):
        return []
    if not isinstance(pause_states, list) or len(pause_states) > MAX_PAUSE_STATES:
        errors["pause_states"] = f"Give a list of up to {MAX_PAUSE_STATES} states."
        return []
    cleaned = []
    for index, entry in enumerate(pause_states):
        where = f"pause_states[{index}]"
        if isinstance(entry, dict) and set(entry) == {"state_id"}:
            state_id = _uuid(entry["state_id"])
            if state_id is None or not State.all_state_objects.filter(pk=state_id, workspace=workspace).exists():
                errors[where] = "Not a state of this workspace."
                continue
            cleaned.append({"state_id": state_id})
        elif isinstance(entry, dict) and "name" in entry and set(entry) <= {"name", "group"}:
            name = entry["name"]
            group = entry.get("group")
            if not isinstance(name, str) or not 0 < len(name.strip()) <= 255:
                errors[where] = "Give a state name of up to 255 characters."
                continue
            if group not in (None, *STATE_GROUPS) or group in CLOSED_GROUPS:
                errors[where] = "The group must be backlog, unstarted, started or triage."
                continue
            cleaned.append({"name": name.strip(), **({"group": group} if group else {})})
        else:
            errors[where] = "Give {state_id} or {name, group}."
    return cleaned


def clean_escalation(escalation, workspace, user, errors: dict) -> dict:
    from plane.chat.models import Channel, ChannelMember
    from plane.chat.models.channel import NAMED_KINDS

    defaults = {"channel_id": None, "notify_assignees": True, "on_warning": True, "on_breach": True}
    if escalation in (None, ""):
        return defaults
    if not isinstance(escalation, dict) or set(escalation) - set(defaults):
        errors["escalation"] = "Give {channel_id, notify_assignees, on_warning, on_breach}."
        return defaults
    cleaned = {**defaults, **escalation}
    for key in ("notify_assignees", "on_warning", "on_breach"):
        if not isinstance(cleaned[key], bool):
            errors[f"escalation.{key}"] = "Give true or false."
    if cleaned["channel_id"] is not None:
        channel_id = _uuid(cleaned["channel_id"])
        channel = (
            Channel.objects.filter(
                pk=channel_id, workspace=workspace, kind__in=NAMED_KINDS, archived_at__isnull=True
            ).first()
            if channel_id
            else None
        )
        if channel is None:
            errors["escalation.channel_id"] = "Not an open channel of this workspace."
        elif (
            channel.kind != "public"
            and user is not None
            and not ChannelMember.objects.filter(channel=channel, user=user).exists()
        ):
            errors["escalation.channel_id"] = "You can only choose a private channel you are in."
        else:
            cleaned["channel_id"] = channel_id
    return cleaned


def clean_calendar(data: dict, errors: dict) -> None:
    try:
        Calendar.build(
            use_business_hours=data.get("use_business_hours", False),
            timezone=data.get("timezone") or "UTC",
            hours=data.get("business_hours") or [],
            holidays=data.get("holidays") or [],
        )
    except CalendarError as error:
        errors["business_hours"] = str(error)


# --------------------------------------------------------------------------- the calendar of a policy


@lru_cache(maxsize=512)
def _calendar(policy_id, version, use_business_hours, timezone, hours_key, holidays_key) -> Calendar:
    import json

    return Calendar.build(
        use_business_hours=use_business_hours,
        timezone=timezone,
        hours=json.loads(hours_key),
        holidays=json.loads(holidays_key),
    )


def calendar_for(policy) -> Calendar:
    import json

    try:
        return _calendar(
            str(policy.id),
            policy.version,
            policy.use_business_hours,
            policy.timezone or "UTC",
            json.dumps(policy.business_hours or [], sort_keys=True),
            json.dumps(policy.holidays or [], sort_keys=True),
        )
    except CalendarError:
        # Saved policies are checked; a broken one measures 24/7 rather than not at all.
        from plane.sla.calendar import ALWAYS

        return ALWAYS


# --------------------------------------------------------------------------- matching


@dataclass
class MatchContext:
    customer_id: str
    # property id -> the customer's values, lower-cased (with each option's id and name)
    properties: dict = field(default_factory=dict)
    priority: str | None = None
    project_id: str | None = None


def context_for(customer_request, issue) -> MatchContext:
    from plane.nexus.models import CustomerPropertyValue

    properties: dict[str, set] = {}
    rows = CustomerPropertyValue.objects.filter(
        customer_id=customer_request.customer_id, property__deleted_at__isnull=True
    ).values_list("property_id", "value", "value_option_id", "value_option__name")
    for property_id, value, option_id, option_name in rows:
        bucket = properties.setdefault(str(property_id), set())
        for item in (value, option_id, option_name):
            if item not in (None, ""):
                bucket.add(str(item).strip().lower())
    return MatchContext(
        customer_id=str(customer_request.customer_id),
        properties=properties,
        priority=(issue.priority or "none") if issue is not None else None,
        project_id=str(issue.project_id) if issue is not None else None,
    )


def matches(policy, ctx: MatchContext) -> bool:
    match = policy.match or {}
    if match.get("customer_ids") and ctx.customer_id not in match["customer_ids"]:
        return False
    for condition in match.get("customer_properties") or []:
        values = ctx.properties.get(condition.get("property_id"), set())
        if not values & {str(value).strip().lower() for value in condition.get("values") or []}:
            return False
    if match.get("priorities") and ctx.priority not in match["priorities"]:
        return False
    if match.get("project_ids") and ctx.project_id not in match["project_ids"]:
        return False
    return True


def choose(policies, ctx: MatchContext):
    """The first enabled policy, in order, that matches."""
    for policy in policies:
        if policy.enabled and matches(policy, ctx):
            return policy
    return None


def pauses(policy, state) -> bool:
    if state is None or policy is None:
        return False
    for entry in policy.pause_states or []:
        if entry.get("state_id"):
            if entry["state_id"] == str(state.id):
                return True
        elif entry.get("name", "").strip().lower() == (state.name or "").strip().lower():
            if not entry.get("group") or entry["group"] == state.group:
                return True
    return False
