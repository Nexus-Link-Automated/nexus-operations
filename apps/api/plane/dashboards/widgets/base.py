# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""What a widget is, and the SQL pieces the widgets share."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import date

from django.db.models import Aggregate, DateField, FloatField, Func
from django.db.models.functions import TruncWeek

from plane.app.permissions.base import ROLE
from plane.dashboards.params import Params
from plane.dashboards.scope import ViewerScope

SIZES = ("S", "M", "L")

# Who may use a widget, by workspace role. Every widget so far is for members and admins (guests never reach the
# dashboard); an admin-only widget (e.g. workspace-wide cost) declares ADMIN.
MEMBER = ROLE.MEMBER.value
ADMIN = ROLE.ADMIN.value


@dataclass(frozen=True)
class Widget:
    key: str
    title: str
    description: str
    # Parameter groups from plane.dashboards.params (DATE_RANGE, PROJECTS, GROUP_BY, LIMIT).
    params: tuple
    # compute(scope, params) -> chart-ready dict; scope is already narrowed to params.project_ids.
    compute: Callable[[ViewerScope, Params], dict]
    group_by: tuple = ()
    # (lowest, highest, default) for LIMIT.
    limit: tuple = (1, 50, 10)
    # The lowest workspace role that may use it.
    min_role: int = MEMBER
    default_size: str = "M"
    # The chart the web app draws: "stacked_bar", "bar", "table".
    chart: str = "stacked_bar"
    # What the numbers count: "items", "days", "minutes", "jobs".
    unit: str = "items"
    notes: tuple = field(default_factory=tuple)

    def allowed_for(self, scope: ViewerScope) -> bool:
        return scope.workspace_role >= self.min_role

    def describe(self) -> dict:
        from plane.dashboards.params import _NAMES, DEFAULT_RANGE, RANGES

        schema = []
        for group in self.params:
            for name in _NAMES[group]:
                item = {"name": name}
                if name == "range":
                    item.update(type="choice", choices=list(RANGES), default=DEFAULT_RANGE)
                elif name in ("date_from", "date_to"):
                    item.update(type="date")
                elif name == "project_ids":
                    item.update(type="project_ids")
                elif name == "group_by":
                    item.update(type="choice", choices=list(self.group_by), default=self.group_by[0])
                elif name == "limit":
                    item.update(type="integer", min=self.limit[0], max=self.limit[1], default=self.limit[2])
                schema.append(item)
        return {
            "key": self.key,
            "title": self.title,
            "description": self.description,
            "params": schema,
            "chart": self.chart,
            "unit": self.unit,
            "sizes": list(SIZES),
            "default_size": self.default_size,
            "min_role": "admin" if self.min_role >= ADMIN else "member",
            "notes": list(self.notes),
        }


class PercentileCont(Aggregate):
    """Postgres `percentile_cont(p) WITHIN GROUP (ORDER BY expr)`: the interpolated p-th percentile, nulls ignored."""

    function = "PERCENTILE_CONT"
    name = "PercentileCont"
    output_field = FloatField()
    template = "%(function)s(%(percentile)s) WITHIN GROUP (ORDER BY %(expressions)s)"

    def __init__(self, expression, percentile: float, **extra):
        if not 0 <= percentile <= 1:
            raise ValueError("percentile must be between 0 and 1")
        super().__init__(expression, percentile=repr(float(percentile)), **extra)


class EpochSeconds(Func):
    """Seconds in an interval (e.g. `F("finished_at") - F("started_at")`)."""

    template = "EXTRACT(EPOCH FROM %(expressions)s)"
    output_field = FloatField()


def week_of(field_name: str, scope: ViewerScope) -> TruncWeek:
    """The Monday (a date) of the ISO week `field_name` falls in, in the workspace's time zone."""
    return TruncWeek(field_name, output_field=DateField(), tzinfo=scope.tz)


def weekly_series(weeks: list[date], rows, dim: str, label: Callable[[object], str], value: str = "n") -> list:
    """Series per `dim` value over `weeks` (zero-filled), from aggregated rows {"week", dim, value}.

    The loop is over aggregated rows (at most weeks x groups), never over the underlying records.
    """
    index = {week: n for n, week in enumerate(weeks)}
    series: dict = {}
    for row in rows:
        key = row[dim]
        entry = series.get(key)
        if entry is None:
            entry = series[key] = {"key": _key(key), "label": label(key), "values": [0] * len(weeks)}
        position = index.get(row["week"])
        if position is not None:
            entry["values"][position] += row[value] or 0
    return sorted(series.values(), key=lambda s: (-sum(s["values"]), s["label"] or "", s["key"] or ""))


def _key(value):
    return None if value is None else str(value)


def days(seconds) -> float | None:
    return None if seconds is None else round(seconds / 86400, 2)


def iso_weeks(weeks: list[date]) -> list[str]:
    return [week.isoformat() for week in weeks]
