# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Time logged (plane.nexus WorkItemWorkLog), per week."""

from __future__ import annotations

from django.db.models import Sum

from plane.dashboards.params import DATE_RANGE, GROUP_BY, PROJECTS, Params
from plane.dashboards.scope import ViewerScope
from plane.nexus.models import WorkItemWorkLog

from .base import Widget, iso_weeks, week_of, weekly_series

# The day a log counts on. WorkItemWorkLog has no "day worked" field yet, so it is the day the log was written.
# When the work log gains `logged_on` (the day the work was done), switch this to it.
LOG_DAY = "created_at"


def time_logged(scope: ViewerScope, params: Params) -> dict:
    """Minutes logged per week, by member or project. Only logs on work items the viewer may see; other people's
    logs only in projects where the viewer is an admin (see plane.dashboards.scope)."""
    start, end = params.window(scope.tz)
    weeks = params.weeks()
    logs = (
        WorkItemWorkLog.objects.filter(
            workspace_id=scope.workspace_id,
            issue__deleted_at__isnull=True,
            issue__is_draft=False,
            **{f"{LOG_DAY}__gte": start, f"{LOG_DAY}__lt": end},
        )
        .filter(scope.issue_q("issue__"))
        .filter(scope.time_log_q())
    )
    if params.group_by == "member":
        dim = "logged_by_id"
        rows = list(
            logs.annotate(week=week_of(LOG_DAY, scope))
            .values("week", dim, "logged_by__display_name")
            .annotate(n=Sum("duration"))
            .order_by()
        )
        names = {row[dim]: row["logged_by__display_name"] or "" for row in rows}
        label = names.get
    else:
        dim = "project_id"
        rows = logs.annotate(week=week_of(LOG_DAY, scope)).values("week", dim).annotate(n=Sum("duration")).order_by()
        label = scope.project_label
    series = weekly_series(weeks, rows, dim, label)
    total = sum(sum(s["values"]) for s in series)
    return {
        "categories": iso_weeks(weeks),
        "series": series,
        "summary": {
            "total_minutes": total,
            # Whether anyone else's time can be in the numbers: the viewer is an admin of a project in scope.
            "includes_others": bool(scope.admin),
            "day_field": LOG_DAY,
        },
    }


TIME_LOGGED = Widget(
    key="time_logged",
    title="Time logged",
    description="Minutes logged per week. Members see their own time; project admins see everyone's in their projects.",
    params=(DATE_RANGE, PROJECTS, GROUP_BY),
    group_by=("member", "project"),
    compute=time_logged,
    chart="stacked_bar",
    unit="minutes",
)
