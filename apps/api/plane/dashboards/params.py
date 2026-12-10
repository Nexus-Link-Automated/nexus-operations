# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""A widget's parameters: parsed from a query string (computing a widget) or from a saved layout (JSON).

| Name | Meaning |
|---|---|
| `range` | `4w`, `12w` (default), `26w` or `52w`: this week and the N-1 weeks before it, in the workspace's time zone |
| `date_from`, `date_to` | A custom range (YYYY-MM-DD, inclusive, workspace time zone) instead of `range`; <= 366 days |
| `project_ids` | Only these projects (comma-separated in a query string); projects the viewer cannot see drop out |
| `group_by` | The widget's own choices; the first is the default |
| `limit` | How many rows (customer health): 1-50, default 10 |

A widget takes only the parameters it declares. A saved layout refuses any other; a query string ignores them, so a
client may send one set of controls to every widget.
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta

from django.utils import timezone

RANGES = {"4w": 4, "12w": 12, "26w": 26, "52w": 52}
DEFAULT_RANGE = "12w"
MAX_DAYS = 366
MAX_PROJECTS = 100

# Parameter groups a widget can declare.
DATE_RANGE = "date_range"
PROJECTS = "projects"
GROUP_BY = "group_by"
LIMIT = "limit"

_NAMES = {
    DATE_RANGE: ("range", "date_from", "date_to"),
    PROJECTS: ("project_ids",),
    GROUP_BY: ("group_by",),
    LIMIT: ("limit",),
}


# Parameters a saved layout holds as plain text.
_TEXT = ("range", "date_from", "date_to", "group_by")


def monday(day: date) -> date:
    return day - timedelta(days=day.weekday())


@dataclass(frozen=True)
class Params:
    range: str | None = None
    date_from: date | None = None
    date_to: date | None = None
    project_ids: tuple | None = None
    group_by: str | None = None
    limit: int | None = None

    def window(self, tz) -> tuple[datetime, datetime]:
        """[start, end) as aware datetimes: midnight of date_from to midnight after date_to, in `tz`."""
        start = datetime.combine(self.date_from, time.min, tzinfo=tz)
        end = datetime.combine(self.date_to + timedelta(days=1), time.min, tzinfo=tz)
        return start, end

    def weeks(self) -> list[date]:
        """The Monday of every week the range touches, oldest first (ISO weeks, so a week may span a year end)."""
        first, last = monday(self.date_from), monday(self.date_to)
        return [first + timedelta(weeks=n) for n in range(((last - first).days // 7) + 1)]

    def as_dict(self) -> dict:
        out = {}
        if self.date_from is not None:
            out.update(range=self.range, date_from=self.date_from.isoformat(), date_to=self.date_to.isoformat())
        if self.project_ids is not None:
            out["project_ids"] = [str(pk) for pk in self.project_ids]
        if self.group_by is not None:
            out["group_by"] = self.group_by
        if self.limit is not None:
            out["limit"] = self.limit
        return out


def _one(value):
    """A query string gives lists; JSON gives plain values."""
    if isinstance(value, (list, tuple)) and not isinstance(value, str):
        return value[-1] if value else None
    return value


def _parse_date(value):
    if isinstance(value, date):
        return value
    try:
        return date.fromisoformat(str(value))
    except (TypeError, ValueError):
        return None


def _whole_number(value):
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    if isinstance(value, str) and value.strip().isdigit():
        return int(value.strip())
    return None


def _project_ids(value):
    """A tuple of UUIDs (duplicates dropped, order kept) from a list or a comma-separated string, else None."""
    if isinstance(value, str):
        value = [value]
    if not isinstance(value, (list, tuple)) or not all(isinstance(item, str) for item in value):
        return None
    items = [part.strip() for item in value for part in item.split(",") if part.strip()]
    try:
        return tuple(dict.fromkeys(uuid.UUID(item) for item in items))
    except ValueError:
        return None


def today_in(tz) -> date:
    return timezone.now().astimezone(tz).date()


def parse_params(widget, raw: dict, tz, *, strict: bool) -> tuple[Params | None, dict]:
    """(params, errors) for `widget` from `raw`. `strict` refuses names the widget does not take (saved layouts)."""
    accepted = {name for group in widget.params for name in _NAMES[group]}
    errors: dict[str, list[str]] = {}
    if not isinstance(raw, dict):
        return None, {"params": ["Must be an object."]}
    if strict:
        for name, value in raw.items():
            if name not in accepted:
                errors[name] = [f"The {widget.key} widget does not take this parameter."]
            elif name in _TEXT and value is not None and not isinstance(value, str):
                # A saved layout holds plain values; a list or an object here is refused, not stored.
                errors[name] = ["Must be text."]
        if errors:
            return None, errors
    values: dict = {}

    if DATE_RANGE in widget.params:
        today = today_in(tz)
        preset = _one(raw.get("range")) or DEFAULT_RANGE
        if not isinstance(preset, str) or preset not in RANGES:
            errors["range"] = [f"Must be one of {', '.join(RANGES)}."]
            preset = DEFAULT_RANGE
        date_to, date_from = today, monday(today) - timedelta(weeks=RANGES[preset] - 1)
        custom = False
        for name in ("date_from", "date_to"):
            value = _one(raw.get(name))
            if value in (None, ""):
                continue
            parsed = _parse_date(value)
            if parsed is None:
                errors[name] = ["Must be a date (YYYY-MM-DD)."]
                continue
            custom = True
            if name == "date_from":
                date_from = parsed
            else:
                date_to = parsed
        if custom and "date_from" not in errors and "date_to" not in errors:
            if not _one(raw.get("date_from")):
                # Only an end date: the preset's length before it.
                date_from = monday(date_to) - timedelta(weeks=RANGES[preset] - 1)
            if date_from > date_to:
                errors["date_from"] = ["Must not be after date_to."]
            elif (date_to - date_from).days + 1 > MAX_DAYS:
                errors["date_to"] = [f"The range may span at most {MAX_DAYS} days."]
        values.update(range=None if custom else preset, date_from=date_from, date_to=date_to)

    if PROJECTS in widget.params:
        value = raw.get("project_ids")
        if value not in (None, "", [], [""]):
            ids = _project_ids(value)
            if ids is None:
                errors["project_ids"] = ["Must be a list of project ids."]
            elif len(ids) > MAX_PROJECTS:
                errors["project_ids"] = [f"At most {MAX_PROJECTS} projects."]
            else:
                values["project_ids"] = ids

    if GROUP_BY in widget.params:
        value = _one(raw.get("group_by")) or widget.group_by[0]
        if not isinstance(value, str) or value not in widget.group_by:
            errors["group_by"] = [f"Must be one of {', '.join(widget.group_by)}."]
        else:
            values["group_by"] = value

    if LIMIT in widget.params:
        value = _one(raw.get("limit"))
        low, high, default = widget.limit
        number = default if value in (None, "") else _whole_number(value)
        if number is None or not low <= number <= high:
            errors["limit"] = [f"Must be a whole number from {low} to {high}."]
        else:
            values["limit"] = number

    if errors:
        return None, errors
    return Params(**values), {}
