# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Every widget's numbers re-derived on a small dataset built here from the models (not the shared `World` helper),
in a workspace east of UTC (Pacific/Auckland, UTC+13 in December), with the expected values worked out by hand in the
comments."""

from datetime import datetime, timedelta, timezone as dt_timezone
from uuid import uuid4

import pytest
from django.db import connection
from django.test.utils import CaptureQueriesContext
from django.utils import timezone

from plane.coding.models import CodingJob
from plane.dashboards import services
from plane.dashboards.params import parse_params
from plane.dashboards.scope import viewer_scope
from plane.dashboards.widgets import WIDGETS
from plane.db.models import Issue, IssueActivity, Project, ProjectMember, State, User, WorkspaceMember
from plane.nexus.models import Customer, CustomerRequest, CustomerWorkItem, WorkItemWorkLog

pytestmark = pytest.mark.django_db

UTC = dt_timezone.utc
RANGE = {"date_from": "2026-12-21", "date_to": "2027-01-10"}
WEEKS = ["2026-12-21", "2026-12-28", "2027-01-04"]  # ISO 2026-W52, 2026-W53, 2027-W01


def utc(text):
    return datetime.fromisoformat(text).replace(tzinfo=UTC)


class Data:
    def __init__(self, workspace, owner):
        workspace.timezone = "Pacific/Auckland"
        workspace.save()
        self.ws = workspace
        self.owner = owner
        owner.display_name = "Olive"
        owner.save()
        self.p = Project.objects.create(name="Pine", identifier="PIN", workspace=workspace, created_by=owner)
        self.q = Project.objects.create(name="Quay", identifier="QUA", workspace=workspace, created_by=owner)
        self.states = {}
        for project in (self.p, self.q):
            ProjectMember.objects.create(project=project, member=owner, role=20, is_active=True)
            self.states[project.id] = {
                group: State.objects.create(
                    name=f"{group}-{project.identifier}", group=group, project=project, workspace=workspace
                )
                for group in ("backlog", "unstarted", "started", "completed", "cancelled", "triage")
            }

    def person(self, name, ws_role, roles):
        user = User.objects.create(email=f"{uuid4().hex[:8]}@example.com", username=uuid4().hex[:12], display_name=name)
        WorkspaceMember.objects.create(workspace=self.ws, member=user, role=ws_role)
        for project, role in roles.items():
            ProjectMember.objects.create(project=project, member=user, role=role, is_active=True)
        return user

    def issue(self, project, group, *, created=None, completed=None, by=None, **fields):
        issue = Issue.objects.create(
            name="x", project=project, workspace=self.ws, state=self.states[project.id][group], **fields
        )
        Issue.all_objects.filter(pk=issue.pk).update(
            created_by_id=(by or self.owner).id,
            created_at=created or timezone.now(),
            completed_at=completed,
        )
        return issue

    def moved(self, issue, project, group, when, deleted=False):
        row = IssueActivity.objects.create(
            issue=issue,
            project=issue.project,
            workspace=self.ws,
            verb="updated",
            field="state",
            new_identifier=self.states[project.id][group].id,
        )
        IssueActivity.objects.filter(pk=row.pk).update(created_at=when, deleted_at=when if deleted else None)

    def scope(self, user=None):
        self.ws.refresh_from_db()
        return viewer_scope(user or self.owner, self.ws)

    def compute(self, key, user=None, **params):
        return services.compute(self.scope(user), WIDGETS[key], params, refresh=True)


@pytest.fixture
def d(workspace, create_user):
    return Data(workspace, create_user)


def series(result):
    return {s["label"]: s["values"] for s in result["series"]}


def test_throughput_iso_weeks_across_the_year_end_in_auckland(d):
    p = d.p
    # Auckland is UTC+13 in summer: 10:30Z is 23:30 local, 11:30Z is 00:30 the next day.
    d.issue(p, "completed", completed=utc("2026-12-20T10:30"))  # Sun 20 Dec 23:30 local: before the range
    d.issue(p, "completed", completed=utc("2026-12-20T11:30"))  # Mon 21 Dec 00:30: first day, W52
    d.issue(p, "completed", completed=utc("2026-12-27T10:30"))  # Sun 27 Dec 23:30: W52
    d.issue(p, "completed", completed=utc("2026-12-27T11:30"))  # Mon 28 Dec 00:30: W53
    d.issue(p, "completed", completed=utc("2026-12-30T00:00"), archived_at=timezone.now())  # archived still counts
    d.issue(p, "completed", completed=utc("2027-01-03T12:00"))  # Mon 4 Jan 01:00: 2027-W01
    d.issue(p, "completed", completed=utc("2027-01-10T10:59"))  # Sun 10 Jan 23:59: last day, W01
    d.issue(p, "completed", completed=utc("2027-01-10T11:00"))  # Mon 11 Jan 00:00: after the range
    # Never counted: cancelled (not done), a draft, a deleted item, a triage item.
    d.issue(p, "cancelled", completed=utc("2026-12-30T00:00"))
    d.issue(p, "completed", completed=utc("2026-12-30T00:00"), is_draft=True)
    gone = d.issue(p, "completed", completed=utc("2026-12-30T00:00"))
    Issue.all_objects.filter(pk=gone.pk).update(deleted_at=timezone.now())
    d.issue(p, "triage", completed=utc("2026-12-30T00:00"))

    result = d.compute("throughput", **RANGE)
    assert result["categories"] == WEEKS
    assert series(result) == {"Pine": [2, 2, 2]}
    assert result["summary"] == {"total": 6, "weekly_average": 2.0}


def test_cycle_time_from_activity_reopened_skipped_and_moved(d):
    p, q = d.p, d.q
    t0 = utc("2026-12-22T00:00")
    day = timedelta(days=1)
    # Plain: to-do at +0.5 (not a start), started +1, done +4 -> cycle 3, lead 4.
    plain = d.issue(p, "completed", created=t0, completed=t0 + 4 * day)
    d.moved(plain, p, "unstarted", t0 + day / 2)
    d.moved(plain, p, "started", t0 + day)
    # Reopened: started +1, done +2, reopened into started +5, done again +6 -> cycle from the first start: 5; lead 6.
    reopened = d.issue(p, "completed", created=t0, completed=t0 + 6 * day)
    d.moved(reopened, p, "started", t0 + day)
    d.moved(reopened, p, "completed", t0 + 2 * day)
    d.moved(reopened, p, "started", t0 + 5 * day)
    d.moved(reopened, p, "completed", t0 + 6 * day)
    # Skipped started (to-do straight to done): no cycle time; lead 2.
    skipped = d.issue(p, "completed", created=t0, completed=t0 + 2 * day)
    d.moved(skipped, p, "unstarted", t0 + day)
    # Moved between projects: started in Quay's state at +1, now in Pine, done +3 -> cycle 2, lead 3.
    moved = d.issue(p, "completed", created=t0, completed=t0 + 3 * day)
    d.moved(moved, q, "started", t0 + day)
    # A deleted activity row is not a start: still only lead time (1).
    ghost = d.issue(p, "completed", created=t0, completed=t0 + day)
    d.moved(ghost, p, "started", t0 + day / 4, deleted=True)

    summary = d.compute("cycle_time", **RANGE)["summary"]
    # Cycle [2, 3, 5]: median 3; p85 at rank 0.85 * 2 = 1.7 -> 3 + 0.7 * (5 - 3) = 4.4.
    # Lead [1, 2, 3, 4, 6]: median 3.
    assert summary == {
        "completed": 5,
        "with_start": 3,
        "without_start": 2,
        "median_days": 3.0,
        "p85_days": 4.4,
        "lead_median_days": 3.0,
    }


def test_cycle_time_ignores_a_start_recorded_after_the_completion(d):
    """A state change written without the model's save (a bulk update) can leave a start after `completed_at`;
    that start is not the start of the work that was completed, and must not give a negative cycle time."""
    t0 = utc("2026-12-22T00:00")
    item = d.issue(d.p, "completed", created=t0, completed=t0 + timedelta(days=2))
    d.moved(item, d.p, "started", t0 + timedelta(days=3))
    summary = d.compute("cycle_time", **RANGE)["summary"]
    assert (summary["with_start"], summary["median_days"]) == (0, None)


def test_work_aging_buckets_and_exclusions(d):
    now = timezone.now()
    p = d.p
    d.issue(p, "backlog", created=now - timedelta(days=1))  # 0-7
    d.issue(p, "started", created=now - timedelta(days=7, minutes=1))  # 7-30 (just over 7 days)
    d.issue(p, "unstarted", created=now - timedelta(days=29))  # 7-30
    d.issue(p, "started", created=now - timedelta(days=30, minutes=1))  # 30-90
    d.issue(p, "backlog", created=now - timedelta(days=200))  # 90+
    # Not open, or not listed: done, cancelled, triage, archived, draft.
    d.issue(p, "completed", created=now - timedelta(days=3))
    d.issue(p, "cancelled", created=now - timedelta(days=3))
    d.issue(p, "triage", created=now - timedelta(days=3))
    d.issue(p, "backlog", created=now - timedelta(days=3), archived_at=now)
    d.issue(p, "backlog", created=now - timedelta(days=3), is_draft=True)

    result = d.compute("work_aging", group_by="project")
    assert result["categories"] == ["0-7d", "7-30d", "30-90d", "90d+"]
    assert series(result) == {"Pine": [1, 2, 1, 1]}
    assert result["summary"]["open"] == 5
    assert result["summary"]["oldest_age_days"] == 200
    assert result["summary"]["median_age_days"] == pytest.approx(29, abs=0.01)


def test_customer_health_archived_and_empty_customers(d):
    now = timezone.now()
    p, q = d.p, d.q
    member = d.person("Mo", 15, {p: 15})  # member of Pine only
    acme = Customer.objects.create(workspace=d.ws, name="Acme")
    Customer.objects.create(workspace=d.ws, name="Beta Co")  # no requests at all
    gamma = Customer.objects.create(workspace=d.ws, name="Gamma")  # only an archived request
    shelved = Customer.objects.create(workspace=d.ws, name="Shelved", archived_at=now)  # archived customer
    r1 = CustomerRequest.objects.create(workspace=d.ws, customer=acme, name="r1")
    CustomerRequest.objects.filter(pk=r1.pk).update(created_at=now - timedelta(days=10))
    CustomerRequest.objects.create(workspace=d.ws, customer=acme, name="r2")
    CustomerRequest.objects.create(workspace=d.ws, customer=acme, name="old", archived_at=now)
    gone = CustomerRequest.objects.create(workspace=d.ws, customer=acme, name="gone")
    CustomerRequest.objects.filter(pk=gone.pk).update(deleted_at=now)
    CustomerRequest.objects.create(workspace=d.ws, customer=gamma, name="g", archived_at=now)
    CustomerRequest.objects.create(workspace=d.ws, customer=shelved, name="s")
    open_item = d.issue(p, "started")
    done_item = d.issue(p, "completed")
    hidden = d.issue(q, "started")  # in Quay: the member does not see it
    for item in (open_item, done_item, hidden):
        CustomerWorkItem.objects.create(workspace=d.ws, customer=acme, issue=item)
    # Linked a second time, through a request: still one item.
    CustomerWorkItem.objects.create(workspace=d.ws, customer=acme, issue=open_item, customer_request=r1)

    result = d.compute("customer_health", user=member)
    rows = [
        (r["name"], r["open_requests"], r["oldest_open_request_days"], r["items_open"], r["items_done"])
        for r in result["rows"]
    ]
    assert rows == [("Acme", 2, 10, 1, 1), ("Beta Co", 0, None, 0, 0), ("Gamma", 0, None, 0, 0)]
    assert result["summary"] == {"customers": 3, "with_open_requests": 1, "open_requests": 2}
    # The owner (in both projects) also counts the Quay item.
    acme_row = d.compute("customer_health")["rows"][0]
    assert (acme_row["items_open"], acme_row["items_done"]) == (2, 1)


def test_coding_success_rate_counts_cancelled_as_ended_and_not_succeeded(d):
    when = utc("2026-12-29T00:00")
    jobs = [
        ("finished", "fixed", 60),
        ("finished", "test_passed", 120),
        ("finished", "bug_found", 180),
        ("finished", "could_not_fix", 240),
        ("finished", "job_error", 300),
        ("cancelled", "job_error", None),
        ("running", None, None),
        ("queued", None, None),
    ]
    for status, outcome, seconds in jobs:
        # One work item per job: only one active job per work item and action is allowed.
        job = CodingJob.objects.create(
            issue=d.issue(d.p, "started"),
            action="fix_bug",
            agent="codex",
            requested_by=d.owner,
            status=status,
            outcome=outcome,
        )
        update = {"created_at": when}
        if seconds:
            update.update(started_at=when, finished_at=when + timedelta(seconds=seconds))
        CodingJob.objects.filter(pk=job.pk).update(**update)

    summary = d.compute("coding_activity", **RANGE)["summary"]
    # Ended: 5 finished + 1 cancelled = 6; succeeded: fixed, test_passed, bug_found = 3; run times 60..300 -> 180.
    assert summary == {"jobs": 8, "ended": 6, "succeeded": 3, "success_rate": 0.5, "median_seconds": 180}


def test_time_logged_follows_the_project_time_report_rule(d):
    """Time follows the same rule as the project time report (worklog-report): every member of a project sees
    everyone's time in it; a restricted guest only the time on work items they created (anyone's)."""
    p, q = d.p, d.q
    member = d.person("Mo", 15, {p: 15})
    guest = d.person("Gil", 15, {p: 5})  # Pine does not let guests see every item
    ws_admin = d.person("Ada", 20, {})  # workspace admin in no project
    mine = d.issue(p, "started", by=guest)
    theirs = d.issue(p, "started")
    other = d.issue(q, "started")
    when = utc("2026-12-29T00:00")
    for issue, minutes, who in (
        (mine, 10, guest),
        (mine, 20, d.owner),
        (theirs, 40, member),
        (theirs, 80, d.owner),
        (other, 160, d.owner),
    ):
        log = WorkItemWorkLog.objects.create(
            issue=issue, project=issue.project, workspace=d.ws, duration=minutes, logged_by=who
        )
        WorkItemWorkLog.objects.filter(pk=log.pk).update(created_at=when, logged_on=when.date())

    def total(user, **extra):
        return d.compute("time_logged", user=user, **RANGE, **extra)["summary"]["total_minutes"]

    assert series(d.compute("time_logged", user=member, **RANGE)) == {
        "Olive": [0, 100, 0],
        "Mo": [0, 40, 0],
        "Gil": [0, 10, 0],
    }
    assert total(member) == 150  # all of Pine, none of Quay
    assert total(guest) == 30  # both logs on the item the guest created
    assert total(ws_admin) == 0
    assert total(d.owner) == 310
    d.p.guest_view_all_features = True
    d.p.save()
    assert total(guest) == 150


def test_the_cache_follows_every_visibility_change(d, settings):
    """A cached result is keyed by what the viewer may see: turning `guest_view_all_features` on or off, archiving a
    project and leaving it each change the key, so nothing stale is served across a permission change."""
    settings.DASHBOARD_CACHE_SECONDS = 60
    guest = d.person("Gil", 15, {d.p: 5})
    d.issue(d.p, "completed", completed=utc("2026-12-29T00:00"), by=guest)
    d.issue(d.p, "completed", completed=utc("2026-12-29T00:00"))

    def total():
        result = services.compute(d.scope(guest), WIDGETS["throughput"], dict(RANGE))
        return result["summary"]["total"], result["cached"]

    assert total() == (1, False)
    assert total() == (1, True)
    d.p.guest_view_all_features = True
    d.p.save()
    assert total() == (2, False)
    d.p.guest_view_all_features = False
    d.p.save()
    assert total() == (1, True)  # the earlier restricted result, still correct for this scope
    d.p.archived_at = timezone.now()
    d.p.save()
    assert total() == (0, False)
    d.p.archived_at = None
    d.p.save()
    assert total() == (1, True)
    ProjectMember.objects.filter(project=d.p, member=guest).update(is_active=False)
    assert total()[0] == 0


def test_time_of_a_moved_work_item_counts_under_its_project_now(d):
    """A log keeps the project it was written in; grouped by project, it belongs to the work item's project now
    (the project the viewer is shown), not to a project they may not be in."""
    item = d.issue(d.q, "started")
    log = WorkItemWorkLog.objects.create(issue=item, project=d.q, workspace=d.ws, duration=25, logged_by=d.owner)
    WorkItemWorkLog.objects.filter(pk=log.pk).update(
        created_at=utc("2026-12-29T00:00"), logged_on=utc("2026-12-29T00:00").date()
    )
    Issue.all_objects.filter(pk=item.pk).update(project=d.p, state=d.states[d.p.id]["started"])
    member = d.person("Mo", 15, {d.p: 15})
    assert series(d.compute("time_logged", user=member, group_by="project", **RANGE)) == {"Pine": [0, 25, 0]}


def test_cycle_time_is_one_query_that_looks_up_each_start_once(d):
    """Groups and the overall numbers come from one query, and the first-start lookup runs once per work item (a
    flattened subquery ran it once per aggregate reading it: three times)."""
    t0 = utc("2026-12-22T00:00")
    day = timedelta(days=1)
    for priority, started, done in (("high", 1, 3), ("high", 1, 5), ("low", 2, 3), ("low", None, 6)):
        item = d.issue(d.p, "completed", created=t0, completed=t0 + done * day, priority=priority)
        if started is not None:
            d.moved(item, d.p, "started", t0 + started * day)
    scope = d.scope()
    widget = WIDGETS["cycle_time"]
    params, _errors = parse_params(widget, {**RANGE, "group_by": "priority"}, scope.tz, strict=False)
    with CaptureQueriesContext(connection) as ctx:
        result = widget.compute(scope, params)
    assert len(ctx.captured_queries) == 1
    with connection.cursor() as cursor:
        cursor.execute("EXPLAIN " + ctx.captured_queries[0]["sql"])
        plan = "\n".join(row[0] for row in cursor.fetchall())
    assert plan.count("SubPlan") <= 1, plan
    # high: cycles 2 and 4 (median 3, p85 3.7), leads 3 and 5; low: cycle 1, leads 3 and 6.
    rows = {
        r["key"]: (r["completed"], r["with_start"], r["median_days"], r["p85_days"], r["lead_median_days"])
        for r in result["rows"]
    }
    assert rows == {"high": (2, 2, 3.0, 3.7, 4.0), "low": (2, 1, 1.0, 1.0, 4.5)}
    assert result["categories"] == ["high", "low"]
    assert result["summary"] == {
        "completed": 4,
        "with_start": 3,
        "without_start": 1,
        "median_days": 2.0,  # cycles 1, 2, 4
        "p85_days": 3.4,  # rank 0.85 * 2 = 1.7 -> 2 + 0.7 * 2
        "lead_median_days": 4.0,  # leads 3, 3, 5, 6
    }
