# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Coding activity (plane.coding jobs): jobs per week, success rate and run time, by agent."""

from __future__ import annotations

from django.db.models import Count, F, Q

from plane.coding.models import CodingJob, JobOutcome, JobStatus
from plane.dashboards.params import DATE_RANGE, GROUP_BY, PROJECTS, Params
from plane.dashboards.scope import ViewerScope

from .base import EpochSeconds, PercentileCont, Widget, iso_weeks, week_of, weekly_series

# A job succeeded when it did what it was asked: fixed the bug, wrote the test, or ran it (a test that finds the bug
# is a success too). "Could not fix", a job error and a cancelled job are not.
SUCCESS_OUTCOMES = (JobOutcome.FIXED, JobOutcome.TEST_WRITTEN, JobOutcome.TEST_PASSED, JobOutcome.BUG_FOUND)
ENDED_STATUSES = (JobStatus.FINISHED, JobStatus.CANCELLED)

_LABELS = {
    "status": dict(JobStatus.choices),
    "agent": {"codex": "Codex", "claude": "Claude"},
    "action": {"fix_bug": "Fix bug", "write_test": "Write test", "write_and_run_test": "Write & run test"},
    "outcome": dict(JobOutcome.choices),
}


def _measures():
    run = EpochSeconds(F("finished_at") - F("started_at"))
    return {
        "jobs": Count("id"),
        "ended": Count("id", filter=Q(status__in=ENDED_STATUSES)),
        "succeeded": Count("id", filter=Q(outcome__in=SUCCESS_OUTCOMES)),
        "median_seconds": PercentileCont(run, 0.5, filter=Q(status=JobStatus.FINISHED, started_at__isnull=False)),
    }


def _rate(succeeded: int, ended: int) -> float | None:
    return round(succeeded / ended, 4) if ended else None


def coding_activity(scope: ViewerScope, params: Params) -> dict:
    """Jobs requested in the range (by the week they were requested), on work items the viewer may see. The success
    rate is succeeded / ended (finished or cancelled); the run time is from the machine starting the job to its end,
    for finished jobs."""
    start, end = params.window(scope.tz)
    weeks = params.weeks()
    jobs = CodingJob.objects.filter(
        workspace_id=scope.workspace_id, created_at__gte=start, created_at__lt=end, issue__deleted_at__isnull=True
    ).filter(scope.issue_q("issue__"))
    dim = params.group_by
    labels = _LABELS[dim]
    rows = jobs.annotate(week=week_of("created_at", scope)).values("week", dim).annotate(n=Count("id")).order_by()
    series = weekly_series(weeks, rows, dim, lambda value: labels.get(value, value or "None"))
    overall = jobs.aggregate(**_measures())
    by_agent = sorted(
        jobs.values("agent").annotate(**_measures()).order_by(), key=lambda row: (-row["jobs"], row["agent"])
    )
    return {
        "categories": iso_weeks(weeks),
        "series": series,
        "rows": [
            {
                "agent": row["agent"],
                "label": _LABELS["agent"].get(row["agent"], row["agent"]),
                "jobs": row["jobs"],
                "ended": row["ended"],
                "succeeded": row["succeeded"],
                "success_rate": _rate(row["succeeded"], row["ended"]),
                "median_seconds": None if row["median_seconds"] is None else round(row["median_seconds"]),
            }
            for row in by_agent
        ],
        "summary": {
            "jobs": overall["jobs"],
            "ended": overall["ended"],
            "succeeded": overall["succeeded"],
            "success_rate": _rate(overall["succeeded"], overall["ended"]),
            "median_seconds": None if overall["median_seconds"] is None else round(overall["median_seconds"]),
        },
    }


CODING_ACTIVITY = Widget(
    key="coding_activity",
    title="Coding activity",
    description="Coding jobs per week, success rate and median run time, by agent.",
    params=(DATE_RANGE, PROJECTS, GROUP_BY),
    group_by=("status", "agent", "action", "outcome"),
    compute=coding_activity,
    chart="stacked_bar",
    unit="jobs",
    default_size="L",
)
