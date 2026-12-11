# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Time logged (plane.nexus WorkItemWorkLog), per week."""

from __future__ import annotations

from django.db.models import DateField, Sum
from django.db.models.functions import TruncWeek

from plane.dashboards.params import DATE_RANGE, GROUP_BY, PROJECTS, Params
from plane.dashboards.scope import ViewerScope
from plane.nexus.models import WorkItemWorkLog

from .base import Widget, iso_weeks, weekly_series

# The day a log counts on: the day the work was done (`logged_on`, a date the person picks), as in the project time
# report and "My time", not the day the log was written.
LOG_DAY = "logged_on"


def _week() -> TruncWeek:
    """The Monday of the ISO week the log's day falls in. A date has no time zone, so none is applied."""
    return TruncWeek(LOG_DAY, output_field=DateField())


def time_logged(scope: ViewerScope, params: Params) -> dict:
    """Minutes logged per week, by member or project: everyone's time on the work items the viewer may see, the same
    rule as the project time report (see plane.dashboards.scope)."""
    weeks = params.weeks()
    logs = WorkItemWorkLog.objects.filter(
        workspace_id=scope.workspace_id,
        issue__deleted_at__isnull=True,
        issue__is_draft=False,
        # Days, both ends included: the range's dates are the workspace's days, and so are the logs'.
        **{f"{LOG_DAY}__gte": params.date_from, f"{LOG_DAY}__lte": params.date_to},
    ).filter(scope.issue_q("issue__"))
    if params.group_by == "member":
        dim = "logged_by_id"
        rows = list(
            logs.annotate(week=_week())
            .values("week", dim, "logged_by__display_name")
            .annotate(n=Sum("duration"))
            .order_by()
        )
        names = {row[dim]: row["logged_by__display_name"] or "" for row in rows}
        label = names.get
    else:
        # The work item's project (a log keeps the project it was written in if the item moves).
        dim = "issue__project_id"
        rows = logs.annotate(week=_week()).values("week", dim).annotate(n=Sum("duration")).order_by()
        label = scope.project_label
    series = weekly_series(weeks, rows, dim, label)
    total = sum(sum(s["values"]) for s in series)
    return {
        "categories": iso_weeks(weeks),
        "series": series,
        "summary": {
            "total_minutes": total,
            "day_field": LOG_DAY,
        },
    }


TIME_LOGGED = Widget(
    key="time_logged",
    title="Time logged",
    description="Minutes logged per week by everyone, on the work items you can see in your projects.",
    params=(DATE_RANGE, PROJECTS, GROUP_BY),
    group_by=("member", "project"),
    compute=time_logged,
    chart="stacked_bar",
    unit="minutes",
)
