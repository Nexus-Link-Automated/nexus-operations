# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Rule conditions: comparisons on the work item (as it is when the rule runs) and the event, joined with AND / OR.

    {"all": [                                       # AND; "any" is OR; groups nest up to MAX_DEPTH deep
        {"field": "priority", "op": "in", "value": ["high", "urgent"]},
        {"any": [
            {"field": "label_ids", "op": "contains", "value": "<label id>"},
            {"field": "target_date", "op": "before", "value": "today+3"}
        ]}
    ]}

An empty object (or an empty group) always holds. Date values are `YYYY-MM-DD`, or `today`, `today+N`, `today-N` in
the workspace's time zone. Priorities compare in the order none < low < medium < high < urgent.
"""

import re
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

from django.utils import timezone

from plane.automation.registry import ConfigError

__all__ = ["CUSTOMER_FIELDS", "FIELDS", "OPERATORS", "evaluate", "validate", "snapshot", "describe", "fields_used"]

MAX_DEPTH = 3
MAX_COMPARISONS = 50

PRIORITIES = ["none", "low", "medium", "high", "urgent"]

# Each field's type decides its operators.
FIELDS = {
    "state_id": ("id", "The work item's state"),
    "state_group": ("enum", "The state's group: backlog, unstarted, started, completed, cancelled, triage"),
    "priority": ("priority", "none, low, medium, high or urgent"),
    "assignee_ids": ("ids", "The people assigned"),
    "label_ids": ("ids", "The labels"),
    "name": ("text", "The title"),
    "description": ("text", "The description, as plain text"),
    "start_date": ("date", "The start date"),
    "target_date": ("date", "The due date"),
    "type_id": ("id", "The work item type"),
    "parent_id": ("id", "The parent work item"),
    "created_by_id": ("id", "Who created it"),
    "cycle_id": ("id", "Its cycle"),
    "module_ids": ("ids", "Its modules"),
    "event.actor_id": ("id", "Who made the change that set the rule off"),
    "event.actor_is_bot": ("bool", "Whether a bot (an agent, the coding agent or an automation) made it"),
    "event.changed_fields": ("ids", "The fields the change touched (state, priority, labels, ...)"),
    "event.comment_text": ("text", "The new comment, as plain text"),
    "customer_request.name": ("text", "The customer request's title (workspace rules only)"),
    "customer_request.customer_id": ("id", "The customer the request is from"),
    "sla.metric": ("enum", "The SLA clock that warned or breached: first_response or resolution"),
    "sla.policy_id": ("id", "The SLA policy of the timer that warned or breached"),
}

# Customer data, for workspace admins only: workspace rules may compare these, project rules may not
# (`services.check_definition`), and the run log never records their values.
CUSTOMER_FIELDS = {"customer_request.name"}

_SCALAR = ["eq", "neq", "in", "not_in", "is_empty", "is_not_empty"]
OPERATORS = {
    "id": _SCALAR,
    "enum": _SCALAR,
    "priority": [*_SCALAR, "gt", "gte", "lt", "lte"],
    "text": [*_SCALAR, "contains", "not_contains", "starts_with"],
    "ids": ["contains", "not_contains", "contains_any", "contains_all", "is_empty", "is_not_empty"],
    "date": ["eq", "neq", "before", "after", "on_or_before", "on_or_after", "is_empty", "is_not_empty"],
    "bool": ["eq", "neq"],
}
_NO_VALUE = {"is_empty", "is_not_empty"}
_LIST_VALUE = {"in", "not_in", "contains_any", "contains_all"}
_RELATIVE = re.compile(r"^today(?:([+-])(\d{1,4}))?$")


def describe() -> dict:
    return {
        "fields": [{"key": key, "type": kind, "description": text} for key, (kind, text) in FIELDS.items()],
        "operators": OPERATORS,
        "max_depth": MAX_DEPTH,
        "max_comparisons": MAX_COMPARISONS,
    }


# --------------------------------------------------------------------------- validation


def _check_value(kind, op, value, where, errors):
    if op in _NO_VALUE:
        return
    if op in _LIST_VALUE:
        if not isinstance(value, list) or not value or len(value) > 100:
            errors[where] = "Give a list of 1 to 100 values."
            return
        values = value
    else:
        values = [value]
    for item in values:
        if kind == "bool":
            if not isinstance(item, bool):
                errors[where] = "Give true or false."
        elif kind == "priority":
            if item not in PRIORITIES:
                errors[where] = f"Give one of {', '.join(PRIORITIES)}."
        elif kind == "date":
            if not isinstance(item, str) or _date(item, ZoneInfo("UTC")) is None:
                errors[where] = "Give a date as YYYY-MM-DD, or today, today+N or today-N."
        elif not isinstance(item, str) or not item or len(item) > 500:
            errors[where] = "Give a text value of up to 500 characters."


def _validate(node, path, depth, counter, errors):
    if not isinstance(node, dict):
        errors[path or "conditions"] = "Each condition is an object."
        return
    groups = [key for key in ("all", "any") if key in node]
    if groups:
        if len(node) != 1:
            errors[path or "conditions"] = 'A group has exactly one key, "all" or "any".'
            return
        if depth >= MAX_DEPTH:
            errors[path or "conditions"] = f"Groups nest at most {MAX_DEPTH} deep."
            return
        items = node[groups[0]]
        if not isinstance(items, list):
            errors[f"{path}.{groups[0]}" if path else groups[0]] = "A group holds a list of conditions."
            return
        for index, item in enumerate(items):
            _validate(
                item, f"{path}.{groups[0]}[{index}]" if path else f"{groups[0]}[{index}]", depth + 1, counter, errors
            )
        return
    if not node and depth == 0:
        return
    counter[0] += 1
    unknown = set(node) - {"field", "op", "value"}
    if unknown:
        errors[path] = f"Unknown keys: {', '.join(sorted(unknown))}."
        return
    field = node.get("field")
    if field not in FIELDS:
        errors[f"{path}.field"] = "Unknown field."
        return
    kind = FIELDS[field][0]
    op = node.get("op")
    if op not in OPERATORS[kind]:
        errors[f"{path}.op"] = f"For {field} use one of {', '.join(OPERATORS[kind])}."
        return
    if op not in _NO_VALUE and "value" not in node:
        errors[f"{path}.value"] = "A value is required."
        return
    _check_value(kind, op, node.get("value"), f"{path}.value", errors)


def validate(conditions) -> dict:
    """Return the conditions to store, or raise ConfigError."""
    if conditions in (None, {}):
        return {}
    errors: dict[str, str] = {}
    counter = [0]
    _validate(conditions, "", 0, counter, errors)
    if counter[0] > MAX_COMPARISONS:
        errors[""] = f"At most {MAX_COMPARISONS} comparisons."
    if errors:
        raise ConfigError(errors)
    return conditions


# --------------------------------------------------------------------------- evaluation


def _date(value, zone) -> date | None:
    if value in (None, ""):
        return None
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    text = str(value).strip().lower()
    match = _RELATIVE.match(text)
    if match:
        today = timezone.now().astimezone(zone).date()
        if match.group(1):
            days = int(match.group(2))
            return today + timedelta(days=days if match.group(1) == "+" else -days)
        return today
    try:
        return date.fromisoformat(text[:10])
    except ValueError:
        return None


def _norm(value):
    return None if value is None else str(value).strip().lower()


def _compare(kind, op, actual, expected, zone) -> bool:
    if op == "is_empty":
        return actual in (None, "", [])
    if op == "is_not_empty":
        return actual not in (None, "", [])
    if kind == "ids":
        have = {_norm(item) for item in actual or []}
        if op == "contains":
            return _norm(expected) in have
        if op == "not_contains":
            return _norm(expected) not in have
        wanted = {_norm(item) for item in expected}
        return bool(have & wanted) if op == "contains_any" else wanted <= have
    if kind == "bool":
        return (bool(actual) == expected) if op == "eq" else (bool(actual) != expected)
    if kind == "date":
        mine, theirs = _date(actual, zone), _date(expected, zone)
        if mine is None or theirs is None:
            return op == "neq" and mine != theirs
        return {
            "eq": mine == theirs,
            "neq": mine != theirs,
            "before": mine < theirs,
            "after": mine > theirs,
            "on_or_before": mine <= theirs,
            "on_or_after": mine >= theirs,
        }[op]
    if op == "in":
        return _norm(actual) in {_norm(item) for item in expected}
    if op == "not_in":
        return _norm(actual) not in {_norm(item) for item in expected}
    if op == "eq":
        return _norm(actual) == _norm(expected)
    if op == "neq":
        return _norm(actual) != _norm(expected)
    if kind == "priority":
        mine = PRIORITIES.index(actual) if actual in PRIORITIES else 0
        theirs = PRIORITIES.index(expected)
        return {"gt": mine > theirs, "gte": mine >= theirs, "lt": mine < theirs, "lte": mine <= theirs}[op]
    text = _norm(actual) or ""
    if op == "contains":
        return _norm(expected) in text
    if op == "not_contains":
        return _norm(expected) not in text
    if op == "starts_with":
        return text.startswith(_norm(expected))
    return False


def _evaluate(node, values, zone, results) -> bool:
    if "all" in node:
        outcomes = [_evaluate(item, values, zone, results) for item in node["all"]]
        return all(outcomes)
    if "any" in node:
        items = node["any"]
        if not items:
            return True
        outcomes = [_evaluate(item, values, zone, results) for item in items]
        return any(outcomes)
    if not node:
        return True
    field, op, expected = node["field"], node["op"], node.get("value")
    actual = values.get(field)
    outcome = _compare(FIELDS[field][0], op, actual, expected, zone)
    shown = None if field in CUSTOMER_FIELDS else actual
    results.append({"field": field, "op": op, "value": expected, "actual": shown, "result": outcome})
    return outcome


def evaluate(conditions, values: dict, zone_name: str = "UTC") -> tuple[bool, list[dict]]:
    """Whether the conditions hold for `values` (`snapshot`), and each comparison's outcome for the run log."""
    if not conditions:
        return True, []
    try:
        zone = ZoneInfo(zone_name or "UTC")
    except Exception:
        zone = ZoneInfo("UTC")
    results: list[dict] = []
    matched = _evaluate(conditions, values, zone, results)
    return matched, results


def fields_used(conditions) -> set[str]:
    if not isinstance(conditions, dict):
        return set()
    if "all" in conditions or "any" in conditions:
        items = conditions.get("all", conditions.get("any"))
        return set().union(*(fields_used(item) for item in items)) if isinstance(items, list) else set()
    return {conditions["field"]} if isinstance(conditions.get("field"), str) else set()


def snapshot(issue, event: dict, rule=None) -> dict:
    """The values conditions compare, from the work item as it is now and the event. Customer names only for a
    workspace rule (`events.customer_names`)."""
    from plane.automation.events import customer_names
    from plane.db.models import CycleIssue, IssueAssignee, IssueLabel, ModuleIssue, User
    from plane.utils.html_processor import strip_tags

    values: dict = {}
    if issue is not None:
        state = issue.state
        values.update(
            {
                "state_id": str(issue.state_id) if issue.state_id else None,
                "state_group": state.group if state else None,
                "priority": issue.priority or "none",
                "assignee_ids": [
                    str(pk) for pk in IssueAssignee.objects.filter(issue=issue).values_list("assignee_id", flat=True)
                ],
                "label_ids": [
                    str(pk) for pk in IssueLabel.objects.filter(issue=issue).values_list("label_id", flat=True)
                ],
                "name": issue.name,
                "description": (issue.description_stripped or strip_tags(issue.description_html or ""))[:5000],
                "start_date": issue.start_date.isoformat() if issue.start_date else None,
                "target_date": issue.target_date.isoformat() if issue.target_date else None,
                "type_id": str(issue.type_id) if issue.type_id else None,
                "parent_id": str(issue.parent_id) if issue.parent_id else None,
                "created_by_id": str(issue.created_by_id) if issue.created_by_id else None,
                "cycle_id": next(
                    (str(pk) for pk in CycleIssue.objects.filter(issue=issue).values_list("cycle_id", flat=True)), None
                ),
                "module_ids": [
                    str(pk) for pk in ModuleIssue.objects.filter(issue=issue).values_list("module_id", flat=True)
                ],
            }
        )
    actor_id = event.get("actor_id")
    values["event.actor_id"] = actor_id
    values["event.actor_is_bot"] = bool(actor_id) and User.objects.filter(pk=actor_id, is_bot=True).exists()
    values["event.changed_fields"] = sorted({change.get("field") for change in event.get("changes") or []} - {None})
    values["event.comment_text"] = (event.get("comment") or {}).get("text")
    request = event.get("customer_request") or {}
    values["customer_request.name"] = customer_names(rule, event)[0] or None
    values["customer_request.customer_id"] = request.get("customer_id")
    sla = event.get("sla") or {}
    values["sla.metric"] = sla.get("metric")
    values["sla.policy_id"] = sla.get("policy_id")
    return values
