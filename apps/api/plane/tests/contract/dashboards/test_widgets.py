# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Every widget's numbers against hand-computed fixtures: weeks across a year end, the workspace's time zone, the
edges of the range, and empty data."""

from datetime import date, timedelta

import pytest
from django.utils import timezone

from plane.dashboards import services
from plane.dashboards.widgets import WIDGETS

from .conftest import at

pytestmark = pytest.mark.django_db

# Monday 2026-12-21 to Sunday 2027-01-10: three ISO weeks, the middle one spanning the year end.
YEAR_END = {"date_from": "2026-12-21", "date_to": "2027-01-10"}
WEEKS = ["2026-12-21", "2026-12-28", "2027-01-04"]


def compute(world, user, key, **params):
    return services.compute(world.scope(user), WIDGETS[key], params, refresh=True)


def by_label(series):
    return {s["label"]: s["values"] for s in series}


# --------------------------------------------------------------------------- throughput


@pytest.fixture
def completions(world):
    a, b = world.a, world.b
    world.item(a, "done", completed=at("2026-12-22T10:00"), priority="high")
    world.item(a, "done", completed=at("2026-12-31T23:00"), priority="high")
    world.item(a, "done", completed=at("2027-01-03T23:59"))  # Sunday: still the year-end week
    world.item(a, "done", completed=at("2027-01-04T00:00"))  # Monday: the next week
    world.item(a, "done", completed=at("2027-01-05T09:00"), archived_at=at("2027-01-06T00:00"))  # archived counts
    world.item(b, "done", completed=at("2026-12-29T12:00"), priority="urgent")
    # Never counted:
    world.item(a, "done", completed=at("2026-12-20T23:59"))  # before the range (UTC)
    world.item(a, "done", completed=at("2027-01-11T00:00"))  # the day after the range
    world.item(a, "done", completed=at("2026-12-30T00:00"), is_draft=True)
    world.item(a, "dropped", completed=None)
    world.item(a, "doing")
    world.soft_delete(world.item(a, "done", completed=at("2026-12-30T00:00")))


def test_throughput_counts_completions_per_iso_week_across_the_year_end(world, completions):
    data = compute(world, world.owner, "throughput", **YEAR_END)
    assert data["categories"] == WEEKS
    assert by_label(data["series"]) == {"Alpha": [1, 2, 2], "Beta": [0, 1, 0]}
    assert data["series"][0]["key"] == str(world.a.id)
    assert data["summary"] == {"total": 6, "weekly_average": 2.0}
    assert data["timezone"] == "UTC"
    assert data["params"] == {"range": None, "date_from": "2026-12-21", "date_to": "2027-01-10", "group_by": "project"}


def test_throughput_by_priority(world, completions):
    data = compute(world, world.owner, "throughput", group_by="priority", **YEAR_END)
    assert by_label(data["series"]) == {"none": [0, 1, 2], "high": [1, 1, 0], "urgent": [0, 1, 0]}


def test_throughput_weeks_and_range_follow_the_workspace_time_zone(world, completions):
    world.workspace.timezone = "Asia/Tokyo"  # UTC+9, no daylight saving
    world.workspace.save()
    data = compute(world, world.owner, "throughput", **YEAR_END)
    assert data["timezone"] == "Asia/Tokyo"
    # 2026-12-20T23:59Z is Monday 2026-12-21 08:59 in Tokyo: now inside the range.
    # 2027-01-03T23:59Z and 2027-01-04T00:00Z are Monday morning in Tokyo: the third week.
    # 2027-01-10T15:00Z onwards is after the range there, so nothing at the end changes.
    assert by_label(data["series"]) == {"Alpha": [2, 1, 3], "Beta": [0, 1, 0]}


def test_throughput_late_evening_completion_moves_back_a_week_west_of_utc(world):
    world.workspace.timezone = "America/Los_Angeles"  # UTC-8 in winter
    world.workspace.save()
    world.item(world.a, "done", completed=at("2027-01-04T05:00"))  # Sunday 2027-01-03 21:00 in Los Angeles
    data = compute(world, world.owner, "throughput", **YEAR_END)
    assert by_label(data["series"]) == {"Alpha": [0, 1, 0]}


def test_throughput_with_no_data_lists_the_weeks_and_no_series(world):
    data = compute(world, world.owner, "throughput", **YEAR_END)
    assert data["categories"] == WEEKS
    assert data["series"] == []
    assert data["summary"] == {"total": 0, "weekly_average": 0.0}


def test_default_range_is_twelve_weeks_ending_today(world):
    data = compute(world, world.owner, "throughput")
    assert len(data["categories"]) == 12
    today = timezone.now().date()
    assert data["params"]["range"] == "12w"
    assert data["params"]["date_to"] == today.isoformat()
    assert data["categories"][-1] == (today - timedelta(days=today.weekday())).isoformat()


# --------------------------------------------------------------------------- cycle time


@pytest.fixture
def cycles(world):
    t0 = at("2026-12-28T09:00")
    a, b = world.a, world.b
    for d in (2, 4, 10):
        issue = world.item(a, "done", created=t0 - timedelta(days=1), completed=t0 + timedelta(days=d))
        world.started(issue, t0)
        if d == 2:
            world.started(issue, t0 + timedelta(days=1), state="review")  # a later start does not count
    # Done without ever being started: no cycle time, but a lead time of 6 days.
    world.item(a, "done", created=t0 - timedelta(days=5), completed=t0 + timedelta(days=1))
    issue = world.item(b, "done", created=t0 - timedelta(days=1), completed=t0 + timedelta(days=1))
    world.started(issue, t0)
    # Started but not completed: not in cycle time.
    open_issue = world.item(a, "doing", created=t0)
    world.started(open_issue, t0)


def test_cycle_time_medians_and_85th_percentiles(world, cycles):
    data = compute(world, world.owner, "cycle_time", **YEAR_END)
    rows = {row["label"]: row for row in data["rows"]}
    # Alpha cycle times 2, 4, 10 days: median 4; p85 at rank 1.7 = 4 + 0.7 * 6 = 8.2.
    # Alpha lead times 3, 5, 6, 11: median 5.5.
    assert rows["Alpha"] == {
        "key": str(world.a.id),
        "label": "Alpha",
        "completed": 4,
        "with_start": 3,
        "median_days": 4.0,
        "p85_days": 8.2,
        "lead_median_days": 5.5,
    }
    assert rows["Beta"]["median_days"] == 1.0 and rows["Beta"]["p85_days"] == 1.0
    # All: cycle 1, 2, 4, 10 -> median 3, p85 at rank 2.55 = 4 + 0.55 * 6 = 7.3; lead 2, 3, 5, 6, 11 -> 5.
    assert data["summary"] == {
        "completed": 5,
        "with_start": 4,
        "without_start": 1,
        "median_days": 3.0,
        "p85_days": 7.3,
        "lead_median_days": 5.0,
    }
    assert data["categories"] == ["Alpha", "Beta"]
    assert data["series"][0] == {"key": "median_days", "label": "Median", "values": [4.0, 1.0]}
    assert data["series"][1]["values"] == [8.2, 1.0]


def test_cycle_time_with_no_completions(world):
    data = compute(world, world.owner, "cycle_time", **YEAR_END)
    assert data["rows"] == [] and data["categories"] == []
    assert data["summary"]["completed"] == 0
    assert data["summary"]["median_days"] is None


# --------------------------------------------------------------------------- work aging


def test_work_aging_buckets_open_items_by_age_and_state_group(world):
    now = timezone.now()
    a = world.a
    world.item(a, "backlog", created=now - timedelta(days=1))
    world.item(a, "todo", created=now - timedelta(days=6, hours=23))  # just under 7 days
    world.item(a, "doing", created=now - timedelta(days=7, minutes=1))  # just over 7 days
    world.item(a, "todo", created=now - timedelta(days=40))
    world.item(a, "review", created=now - timedelta(days=100))
    world.item(world.b, "doing", created=now - timedelta(days=2))
    # Not open, or not listed: never counted.
    world.item(a, "done", created=now - timedelta(days=50))
    world.item(a, "dropped", created=now - timedelta(days=50))
    world.item(a, "todo", created=now - timedelta(days=50), archived_at=now)
    world.item(a, "todo", created=now - timedelta(days=50), is_draft=True)

    data = compute(world, world.owner, "work_aging")
    assert data["categories"] == ["0-7d", "7-30d", "30-90d", "90d+"]
    assert [(s["key"], s["values"]) for s in data["series"]] == [
        ("backlog", [1, 0, 0, 0]),
        ("unstarted", [1, 0, 1, 0]),
        ("started", [1, 1, 0, 1]),
    ]
    assert data["summary"]["open"] == 6
    assert data["summary"]["oldest_age_days"] == 100
    # Ages 1, 2, 6.96, 7.0, 40, 100 days: the median is between 6.96 and 7.0.
    assert 6.9 < data["summary"]["median_age_days"] < 7.01
    assert "date_from" not in data["params"]

    by_project = compute(world, world.owner, "work_aging", group_by="project")
    assert by_label(by_project["series"]) == {"Alpha": [2, 1, 1, 1], "Beta": [1, 0, 0, 0]}


def test_work_aging_with_nothing_open(world):
    data = compute(world, world.owner, "work_aging")
    assert data["series"] == []
    assert data["summary"] == {"open": 0, "median_age_days": None, "oldest_age_days": None}


# --------------------------------------------------------------------------- time logged


@pytest.fixture
def logs(world):
    a_item = world.item(world.a, "doing")
    b_item = world.item(world.b, "doing")
    world.log(a_item, 60, world.owner, at("2026-12-22T09:00"))
    world.log(a_item, 30, world.member_a, at("2026-12-23T09:00"))
    world.log(a_item, 45, world.member_a, at("2027-01-03T23:00"))  # year-end week (UTC)
    world.log(b_item, 120, world.member_b, at("2026-12-30T09:00"))
    world.log(a_item, 999, world.member_a, at("2027-01-11T00:00"))  # after the range
    deleted = world.item(world.a, "doing")
    world.log(deleted, 500, world.member_a, at("2026-12-30T09:00"))
    world.soft_delete(deleted)
    return {"a": a_item, "b": b_item}


def test_time_logged_by_member_for_a_member_of_both_projects(world, logs):
    data = compute(world, world.owner, "time_logged", **YEAR_END)
    assert data["categories"] == WEEKS
    assert by_label(data["series"]) == {"Ben": [0, 120, 0], "Mia": [30, 45, 0], "Olive": [60, 0, 0]}
    assert data["summary"] == {"total_minutes": 255, "day_field": "logged_on"}


def test_time_logged_by_project(world, logs):
    data = compute(world, world.owner, "time_logged", group_by="project", **YEAR_END)
    assert by_label(data["series"]) == {"Alpha": [90, 45, 0], "Beta": [0, 120, 0]}


def test_time_logged_counts_on_the_day_worked_not_the_day_written(world):
    """`logged_on` is the day the work was done: a log written later (or earlier) counts in that day's week, and a
    log for a day outside the range is left out wherever it was written."""
    item = world.item(world.a, "doing")
    world.log(item, 25, world.member_a, at("2027-01-05T09:00"), day=date(2026, 12, 23))  # written in week 3
    world.log(item, 35, world.member_a, at("2026-12-23T09:00"), day=date(2027, 1, 12))  # a day after the range
    data = compute(world, world.owner, "time_logged", **YEAR_END)
    assert by_label(data["series"]) == {"Mia": [25, 0, 0]}
    assert data["summary"]["total_minutes"] == 25


def test_time_logged_days_do_not_move_with_the_time_zone(world, logs):
    """A day worked is a date, not an instant: the workspace's time zone does not move it to another week."""
    world.workspace.timezone = "Asia/Tokyo"
    world.workspace.save()
    data = compute(world, world.owner, "time_logged", **YEAR_END)
    # 2027-01-03 is a Sunday: the week of 2026-12-28, in any time zone.
    assert by_label(data["series"])["Mia"] == [30, 45, 0]


def test_time_logged_with_no_logs(world):
    data = compute(world, world.owner, "time_logged", **YEAR_END)
    assert data["series"] == [] and data["summary"]["total_minutes"] == 0


# --------------------------------------------------------------------------- customer health


@pytest.fixture
def customers(world):
    now = timezone.now()
    acme = world.customer("Acme")
    world.request(acme, "Export", now - timedelta(days=10))
    request = world.request(acme, "SSO", now - timedelta(days=3))
    world.request(acme, "Old", now - timedelta(days=90), archived_at=now)  # archived: not open
    a_done = world.item(world.a, "done")
    a_open = world.item(world.a, "doing")
    b_open = world.item(world.b, "todo")
    world.link(acme, a_done)
    world.link(acme, a_open)
    world.link(acme, a_open, request)  # the same work item through a request: counted once
    world.link(acme, b_open)
    globex = world.customer("Globex")
    world.request(globex, "Invoices", now - timedelta(days=20))
    world.customer("Initech")
    world.customer("Gone", archived_at=now)
    return acme


def test_customer_health_orders_by_open_requests_and_counts_linked_items(world, customers):
    data = compute(world, world.owner, "customer_health")
    rows = [{k: v for k, v in row.items() if k != "customer_id"} for row in data["rows"]]
    assert rows == [
        {"name": "Acme", "open_requests": 2, "oldest_open_request_days": 10, "items_open": 2, "items_done": 1},
        {"name": "Globex", "open_requests": 1, "oldest_open_request_days": 20, "items_open": 0, "items_done": 0},
        {"name": "Initech", "open_requests": 0, "oldest_open_request_days": None, "items_open": 0, "items_done": 0},
    ]
    assert data["rows"][0]["customer_id"] == str(customers.id)
    assert data["summary"] == {"customers": 3, "with_open_requests": 2, "open_requests": 3}
    assert data["categories"] == ["Acme", "Globex", "Initech"]
    assert data["series"][0] == {"key": "open_requests", "label": "Open requests", "values": [2, 1, 0]}


def test_customer_health_limit_and_project_filter(world, customers):
    data = compute(world, world.owner, "customer_health", limit="1", project_ids=[str(world.b.id)])
    assert [(r["name"], r["items_open"], r["items_done"]) for r in data["rows"]] == [("Acme", 1, 0)]
    assert data["params"] == {"project_ids": [str(world.b.id)], "limit": 1}


def test_customer_health_with_no_customers(world):
    data = compute(world, world.owner, "customer_health")
    assert data["rows"] == []
    assert data["summary"] == {"customers": 0, "with_open_requests": 0, "open_requests": 0}


# --------------------------------------------------------------------------- coding activity


@pytest.fixture
def jobs(world):
    t = at("2026-12-29T10:00")
    a = [world.item(world.a, "doing") for _ in range(5)]
    world.job(a[0], created=t, outcome="fixed", run=timedelta(seconds=600))
    world.job(a[1], created=t, action="write_test", outcome="job_error", run=timedelta(seconds=120))
    world.job(
        a[2], created=t, agent="claude", action="write_and_run_test", outcome="bug_found", run=timedelta(seconds=300)
    )
    world.job(a[3], created=t + timedelta(days=7), agent="claude", status="cancelled", outcome="job_error")
    world.job(a[4], created=t + timedelta(days=7), status="running")
    b = world.item(world.b, "doing")
    world.job(b, created=at("2026-12-21T00:00"), agent="claude", outcome="fixed", run=timedelta(seconds=900))
    world.job(world.item(world.a, "doing"), created=at("2027-01-11T00:00"), outcome="fixed")  # after the range


def test_coding_activity_success_rate_and_run_time(world, jobs):
    data = compute(world, world.owner, "coding_activity", **YEAR_END)
    assert data["categories"] == WEEKS
    assert by_label(data["series"]) == {"Finished": [1, 3, 0], "Cancelled": [0, 0, 1], "Running": [0, 0, 1]}
    # 6 jobs, 5 ended, 3 succeeded (two fixed, one bug found); run times 120, 300, 600, 900 -> median 450.
    assert data["summary"] == {"jobs": 6, "ended": 5, "succeeded": 3, "success_rate": 0.6, "median_seconds": 450}
    assert data["rows"] == [
        {
            "agent": "claude",
            "label": "Claude",
            "jobs": 3,
            "ended": 3,
            "succeeded": 2,
            "success_rate": 0.6667,
            "median_seconds": 600,
        },
        {
            "agent": "codex",
            "label": "Codex",
            "jobs": 3,
            "ended": 2,
            "succeeded": 1,
            "success_rate": 0.5,
            "median_seconds": 360,
        },
    ]


@pytest.mark.parametrize(
    ("group_by", "expected"),
    [
        ("agent", {"Codex": [0, 2, 1], "Claude": [1, 1, 1]}),
        ("action", {"Fix bug": [1, 1, 2], "Write test": [0, 1, 0], "Write & run test": [0, 1, 0]}),
        ("outcome", {"Fixed": [1, 1, 0], "Job error": [0, 1, 1], "Bug found": [0, 1, 0], "None": [0, 0, 1]}),
    ],
)
def test_coding_activity_group_by(world, jobs, group_by, expected):
    data = compute(world, world.owner, "coding_activity", group_by=group_by, **YEAR_END)
    assert by_label(data["series"]) == expected


def test_coding_activity_with_no_jobs(world):
    data = compute(world, world.owner, "coding_activity", **YEAR_END)
    assert data["series"] == [] and data["rows"] == []
    assert data["summary"] == {"jobs": 0, "ended": 0, "succeeded": 0, "success_rate": None, "median_seconds": None}
