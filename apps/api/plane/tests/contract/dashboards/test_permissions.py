# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Each widget counts only what the viewer may see: their projects and a restricted guest's own work items. Time logs
follow their work item, as in the project time report: every project member counts everyone's time in the project. A
workspace admin gets no project they are not a member of."""

from datetime import timedelta

import pytest
from django.utils import timezone

from plane.dashboards import services
from plane.dashboards.widgets import WIDGETS
from plane.db.models import ProjectMember

from .conftest import at

pytestmark = pytest.mark.django_db

RANGE = {"date_from": "2026-12-21", "date_to": "2027-01-10"}
WHEN = at("2026-12-29T10:00")


def compute(world, user, key, **params):
    return services.compute(world.scope(user), WIDGETS[key], params, refresh=True)


def labels(data):
    return {s["label"]: s["values"] for s in data["series"]}


@pytest.fixture
def data(world):
    """In each project: one item created by the owner and one by guest_a (A only), each completed, started, aged,
    with a time log, a coding job and a customer link."""
    now = timezone.now()
    acme = world.customer("Acme")
    made = {}
    for project, creator in ((world.a, world.owner), (world.a, world.guest_a), (world.b, world.owner)):
        done = world.item(project, "done", created=WHEN - timedelta(days=3), completed=WHEN, creator=creator)
        world.started(done, WHEN - timedelta(days=1))
        world.item(project, "todo", created=now - timedelta(days=2), creator=creator)
        world.job(done, created=WHEN, outcome="fixed", run=timedelta(seconds=60))
        world.link(acme, done)
        made[(project.identifier, creator.display_name)] = done
    a_owner, a_guest, b_owner = made[("ALP", "Olive")], made[("ALP", "Gus")], made[("BET", "Olive")]
    world.log(a_owner, 10, world.owner, WHEN)
    world.log(a_owner, 20, world.member_a, WHEN)
    world.log(a_guest, 40, world.guest_a, WHEN)
    world.log(b_owner, 80, world.member_b, WHEN)
    return made


def test_a_member_of_a_sees_only_a(world, data):
    user = world.member_a
    assert labels(compute(world, user, "throughput", **RANGE)) == {"Alpha": [0, 2, 0]}
    assert compute(world, user, "cycle_time", **RANGE)["categories"] == ["Alpha"]
    assert labels(compute(world, user, "work_aging", group_by="project")) == {"Alpha": [2, 0, 0, 0]}
    assert compute(world, user, "coding_activity", **RANGE)["summary"]["jobs"] == 2
    acme = compute(world, user, "customer_health")["rows"][0]
    assert (acme["items_open"], acme["items_done"]) == (0, 2)


def test_a_member_of_b_sees_only_b(world, data):
    user = world.member_b
    assert labels(compute(world, user, "throughput", **RANGE)) == {"Beta": [0, 1, 0]}
    assert compute(world, user, "coding_activity", **RANGE)["summary"]["jobs"] == 1
    assert compute(world, user, "customer_health")["rows"][0]["items_done"] == 1


def test_a_project_filter_for_a_project_the_viewer_is_not_in_gives_nothing(world, data):
    for key in ("throughput", "time_logged", "coding_activity"):
        result = compute(world, world.member_a, key, project_ids=[str(world.b.id)], **RANGE)
        assert result["series"] == [], key
    assert compute(world, world.member_a, "work_aging", project_ids=str(world.b.id))["series"] == []
    rows = compute(world, world.member_a, "customer_health", project_ids=[str(world.b.id)])["rows"]
    assert (rows[0]["items_open"], rows[0]["items_done"]) == (0, 0)


def test_a_restricted_guest_counts_only_the_work_items_they_created(world, data):
    user = world.guest_a
    assert labels(compute(world, user, "throughput", **RANGE)) == {"Alpha": [0, 1, 0]}
    assert compute(world, user, "cycle_time", **RANGE)["summary"]["completed"] == 1
    assert compute(world, user, "work_aging")["summary"]["open"] == 1
    assert compute(world, user, "coding_activity", **RANGE)["summary"]["jobs"] == 1
    assert compute(world, user, "customer_health")["rows"][0]["items_done"] == 1
    # Only the time on the item they created (here only theirs); not the owner's or Mia's on the owner's item.
    assert labels(compute(world, user, "time_logged", **RANGE)) == {"Gus": [0, 40, 0]}


def test_a_restricted_guest_counts_everyones_time_on_the_items_they_created(world, data):
    # As in the project time report: a restricted guest sees all the time logged on the items they created.
    world.log(data[("ALP", "Gus")], 7, world.owner, WHEN)
    assert labels(compute(world, world.guest_a, "time_logged", **RANGE)) == {"Gus": [0, 40, 0], "Olive": [0, 7, 0]}


def test_a_guest_of_a_project_that_lets_guests_see_everything_counts_everything(world, data):
    world.a.guest_view_all_features = True
    world.a.save()
    user = world.guest_a
    assert labels(compute(world, user, "throughput", **RANGE)) == {"Alpha": [0, 2, 0]}
    # Everyone's time in A, as the project time report shows them.
    assert labels(compute(world, user, "time_logged", **RANGE)) == {
        "Olive": [0, 10, 0],
        "Mia": [0, 20, 0],
        "Gus": [0, 40, 0],
    }


def test_a_member_sees_everyones_time_in_their_projects(world, data):
    # The same rule as the project time report (worklog-report): any project member sees the project's time.
    assert labels(compute(world, world.member_a, "time_logged", **RANGE)) == {
        "Olive": [0, 10, 0],
        "Mia": [0, 20, 0],
        "Gus": [0, 40, 0],
    }
    assert labels(compute(world, world.member_b, "time_logged", **RANGE)) == {"Ben": [0, 80, 0]}


def test_a_project_admin_sees_everyones_time_in_their_projects(world, data):
    assert labels(compute(world, world.owner, "time_logged", **RANGE)) == {
        "Olive": [0, 10, 0],
        "Mia": [0, 20, 0],
        "Gus": [0, 40, 0],
        "Ben": [0, 80, 0],
    }


def test_the_project_role_does_not_change_whose_time_counts(world, data):
    # member_a is admin of A and a plain member of B: everyone's time in both.
    ProjectMember.objects.filter(project=world.a, member=world.member_a).update(role=20)
    ProjectMember.objects.create(project=world.b, member=world.member_a, role=15, is_active=True)
    world.log(data[("BET", "Olive")], 5, world.member_a, WHEN)
    assert labels(compute(world, world.member_a, "time_logged", group_by="project", **RANGE)) == {
        "Alpha": [0, 70, 0],
        "Beta": [0, 85, 0],
    }


def test_a_workspace_admin_gets_nothing_from_a_project_they_are_not_in(world, data):
    user = world.ws_admin_a  # workspace admin, member of A only
    assert labels(compute(world, user, "throughput", **RANGE)) == {"Alpha": [0, 2, 0]}
    # Workspace admin and member of A: everyone's time in A, none of B's.
    assert labels(compute(world, user, "time_logged", **RANGE)) == {
        "Olive": [0, 10, 0],
        "Mia": [0, 20, 0],
        "Gus": [0, 40, 0],
    }
    assert compute(world, user, "coding_activity", **RANGE)["summary"]["jobs"] == 2
    acme = compute(world, user, "customer_health")["rows"][0]
    assert acme["items_done"] == 2


def test_an_inactive_or_archived_project_membership_counts_for_nothing(world, data):
    ProjectMember.objects.filter(project=world.a, member=world.member_a).update(is_active=False)
    assert compute(world, world.member_a, "throughput", **RANGE)["series"] == []
    world.b.archived_at = timezone.now()
    world.b.save()
    assert compute(world, world.member_b, "throughput", **RANGE)["series"] == []


def test_the_cache_is_per_viewer_and_dropped_when_their_projects_change(world, data, settings):
    settings.DASHBOARD_CACHE_SECONDS = 60
    widget = WIDGETS["throughput"]
    first = services.compute(world.scope(world.member_a), widget, dict(RANGE))
    assert first["cached"] is False
    again = services.compute(world.scope(world.member_a), widget, dict(RANGE))
    assert again["cached"] is True and again["series"] == first["series"]
    # Another viewer with the same parameters never gets member_a's result.
    other = services.compute(world.scope(world.member_b), widget, dict(RANGE))
    assert other["cached"] is False and labels(other) == {"Beta": [0, 1, 0]}
    # Removed from A: the next result is computed afresh, not served from the cache.
    ProjectMember.objects.filter(project=world.a, member=world.member_a).update(is_active=False)
    after = services.compute(world.scope(world.member_a), widget, dict(RANGE))
    assert after["cached"] is False and after["series"] == []
    # refresh skips the cache.
    assert services.compute(world.scope(world.member_b), widget, dict(RANGE), refresh=True)["cached"] is False


def test_a_member_of_no_project_gets_empty_widgets_not_errors(world, data):
    loner = world.user("Lou", 15)
    for key in WIDGETS:
        result = compute(world, loner, key, **({} if key in ("work_aging", "customer_health") else RANGE))
        assert result["series"] == [] or all(not any(s["values"]) for s in result["series"]), key
    acme = compute(world, loner, "customer_health")["rows"][0]
    # The customer and its request are workspace-wide; none of the linked work items are visible.
    assert (acme["name"], acme["items_open"], acme["items_done"]) == ("Acme", 0, 0)
