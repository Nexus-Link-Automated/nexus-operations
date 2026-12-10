# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Work item widgets: throughput, cycle time and work aging."""

from __future__ import annotations

from datetime import timedelta

from django.db import connection
from django.db.models import Case, CharField, Count, F, Min, OuterRef, Subquery, Value, When
from django.utils import timezone

from plane.dashboards.params import DATE_RANGE, GROUP_BY, PROJECTS, Params
from plane.dashboards.scope import ViewerScope
from plane.db.models import Issue, IssueActivity, State

from .base import EpochSeconds, PercentileCont, Widget, days, iso_weeks, week_of, weekly_series

COMPLETED = "completed"
OPEN_GROUPS = ("backlog", "unstarted", "started")
PRIORITIES = ("urgent", "high", "medium", "low", "none")

# Work-aging buckets: [lower, upper) in days since the work item was created.
AGE_BUCKETS = (("0-7d", 0, 7), ("7-30d", 7, 30), ("30-90d", 30, 90), ("90d+", 90, None))


def _history(scope: ViewerScope):
    """Work items that count for throughput and cycle time: not deleted, not drafts, not in triage (intake), in a
    project the viewer may see. Archived work items still count: they were done in their week."""
    return (
        Issue.objects.filter(workspace_id=scope.workspace_id, is_draft=False)
        .exclude(state__group="triage")
        .filter(scope.issue_q())
    )


def _dimension(group_by: str):
    """(field to group on, label for a value)."""
    return {"project": "project_id", "priority": "priority", "state_group": "state__group"}[group_by]


def _labeller(scope: ViewerScope, group_by: str):
    if group_by == "project":
        return scope.project_label
    return lambda value: value or ""


def throughput(scope: ViewerScope, params: Params) -> dict:
    """Work items completed per week: the week of `completed_at` (the last time each moved into a completed
    state), in the workspace's time zone."""
    start, end = params.window(scope.tz)
    weeks = params.weeks()
    dim = _dimension(params.group_by)
    rows = (
        _history(scope)
        .filter(state__group=COMPLETED, completed_at__gte=start, completed_at__lt=end)
        .annotate(week=week_of("completed_at", scope))
        .values("week", dim)
        .annotate(n=Count("id"))
        .order_by()
    )
    series = weekly_series(weeks, rows, dim, _labeller(scope, params.group_by))
    total = sum(sum(s["values"]) for s in series)
    return {
        "categories": iso_weeks(weeks),
        "series": series,
        "summary": {
            "total": total,
            "weekly_average": round(total / len(weeks), 2) if weeks else 0,
        },
    }


def _first_start(scope: ViewerScope):
    """When the work item first moved into a started state, from its activity (indexed by work item). Any project's
    started states count, so a work item moved between projects keeps its start. A start recorded after the
    completion (a state written without the model's save) is not the start of the completed work, so it is left out
    rather than giving a negative cycle time."""
    started_states = State.all_state_objects.filter(workspace_id=scope.workspace_id, group="started").values("id")
    return Subquery(
        IssueActivity.objects.filter(
            issue_id=OuterRef("pk"),
            field="state",
            new_identifier__in=started_states,
            deleted_at__isnull=True,
            created_at__lte=OuterRef("completed_at"),
        )
        .order_by()
        .values("issue_id")
        .annotate(first=Min("created_at"))
        .values("first")[:1]
    )


# Per group and overall in one pass. The inner query's `OFFSET 0` keeps Postgres from flattening it into the
# aggregate: flattened, the first-start subquery is copied into every aggregate that reads it and runs three times
# per work item (measured: ~130 ms instead of ~45 ms per query on 7,500 completions, and it ran in two queries).
_CYCLE_SQL = """
SELECT g, GROUPING(g) AS overall,
       COUNT(*) AS completed,
       COUNT(started) AS with_start,
       PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM (done - started))) AS median,
       PERCENTILE_CONT(0.85) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM (done - started))) AS p85,
       PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM (done - made))) AS lead_median
FROM (%s OFFSET 0) AS completed_items
GROUP BY GROUPING SETS ((g), ())
"""


def cycle_time(scope: ViewerScope, params: Params) -> dict:
    """Days from a work item's first move into a started state to its completion, for work items completed in the
    range. Work items that never passed through a started state have no cycle time; they are counted in
    `without_start` and still count in the lead time (created -> completed)."""
    start, end = params.window(scope.tz)
    dim = _dimension(params.group_by)
    completed = (
        _history(scope)
        .filter(state__group=COMPLETED, completed_at__gte=start, completed_at__lt=end)
        .annotate(g=F(dim), done=F("completed_at"), made=F("created_at"), started=_first_start(scope))
        .values("g", "done", "made", "started")
        .order_by()
    )
    inner, inner_params = completed.query.sql_with_params()
    names = ("g", "overall", "completed", "with_start", "median", "p85", "lead_median")
    with connection.cursor() as cursor:
        # Concatenated, not str.format: the inner SQL is Django's own, with its values as parameters.
        cursor.execute(_CYCLE_SQL.replace("%s", inner, 1), inner_params)
        results = [dict(zip(names, row)) for row in cursor.fetchall()]
    overall = next(row for row in results if row["overall"])
    rows = [row for row in results if not row["overall"]]
    label = _labeller(scope, params.group_by)
    rows.sort(key=lambda row: (-(row["completed"] or 0), label(row["g"]) or "", str(row["g"])))
    groups = [
        {
            "key": None if row["g"] is None else str(row["g"]),
            "label": label(row["g"]),
            "completed": row["completed"],
            "with_start": row["with_start"],
            "median_days": days(row["median"]),
            "p85_days": days(row["p85"]),
            "lead_median_days": days(row["lead_median"]),
        }
        for row in rows
    ]
    return {
        "categories": [group["label"] for group in groups],
        "series": [
            {"key": "median_days", "label": "Median", "values": [g["median_days"] for g in groups]},
            {"key": "p85_days", "label": "85th percentile", "values": [g["p85_days"] for g in groups]},
        ],
        "rows": groups,
        "summary": {
            "completed": overall["completed"],
            "with_start": overall["with_start"],
            "without_start": overall["completed"] - overall["with_start"],
            "median_days": days(overall["median"]),
            "p85_days": days(overall["p85"]),
            "lead_median_days": days(overall["lead_median"]),
        },
    }


def work_aging(scope: ViewerScope, params: Params) -> dict:
    """Open work items (backlog, unstarted, started) by how long ago they were created, now. Archived, draft and
    intake work items are left out, as in Plane's lists."""
    now = timezone.now()
    whens = [
        When(created_at__gt=now - timedelta(days=upper), then=Value(name))
        for name, _lower, upper in AGE_BUCKETS
        if upper is not None
    ]
    bucket = Case(*whens, default=Value(AGE_BUCKETS[-1][0]), output_field=CharField())
    dim = _dimension(params.group_by)
    open_items = Issue.issue_objects.filter(workspace_id=scope.workspace_id, state__group__in=OPEN_GROUPS).filter(
        scope.issue_q()
    )
    rows = open_items.annotate(bucket=bucket).values("bucket", dim).annotate(n=Count("id")).order_by()
    overall = open_items.aggregate(
        total=Count("id"),
        median=PercentileCont(EpochSeconds(Value(now) - F("created_at")), 0.5),
        oldest=Min("created_at"),
    )
    names = [name for name, _lower, _upper in AGE_BUCKETS]
    position = {name: n for n, name in enumerate(names)}
    label = _labeller(scope, params.group_by)
    series: dict = {}
    for row in rows:
        key = row[dim]
        entry = series.setdefault(
            key, {"key": None if key is None else str(key), "label": label(key), "values": [0] * len(names)}
        )
        entry["values"][position[row["bucket"]]] += row["n"]
    order = {group: n for n, group in enumerate(OPEN_GROUPS)} if params.group_by == "state_group" else None
    if order is None and params.group_by == "priority":
        order = {p: n for n, p in enumerate(PRIORITIES)}
    ordered = sorted(
        series.values(),
        key=(lambda s: order.get(s["key"], 99)) if order else (lambda s: (-sum(s["values"]), s["label"] or "")),
    )
    oldest = overall["oldest"]
    return {
        "categories": names,
        "series": ordered,
        "summary": {
            "open": overall["total"],
            "median_age_days": days(overall["median"]),
            "oldest_age_days": (now - oldest).days if oldest else None,
        },
    }


THROUGHPUT = Widget(
    key="throughput",
    title="Throughput",
    description="Work items completed per week.",
    params=(DATE_RANGE, PROJECTS, GROUP_BY),
    group_by=("project", "priority"),
    compute=throughput,
    chart="stacked_bar",
    unit="items",
)

CYCLE_TIME = Widget(
    key="cycle_time",
    title="Cycle time",
    description="Median and 85th percentile days from started to completed, for work items completed in the range.",
    params=(DATE_RANGE, PROJECTS, GROUP_BY),
    group_by=("project", "priority"),
    compute=cycle_time,
    chart="bar",
    unit="days",
    notes=("Work items that never passed through a started state have no cycle time; see without_start.",),
)

WORK_AGING = Widget(
    key="work_aging",
    title="Work aging",
    description="Open work items by age since creation.",
    params=(PROJECTS, GROUP_BY),
    group_by=("state_group", "project", "priority"),
    compute=work_aging,
    chart="stacked_bar",
    unit="items",
)
