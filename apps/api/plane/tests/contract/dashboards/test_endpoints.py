# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""The endpoints on both mounts: who may call them, validation, layouts, and how many queries a widget costs."""

from datetime import timedelta

import pytest
from django.db import connection
from django.test.utils import CaptureQueriesContext

from plane.dashboards import services
from plane.dashboards.models import DashboardLayout
from plane.dashboards.widgets import WIDGETS

from .conftest import at, session, token_client

pytestmark = pytest.mark.django_db

KEYS = ["throughput", "cycle_time", "work_aging", "time_logged", "customer_health", "coding_activity"]
BASES = ["/api/v1", "/api"]


def client_for(user, base):
    return token_client(user) if base == "/api/v1" else session(user)


# --------------------------------------------------------------------------- access


@pytest.mark.parametrize("base", BASES)
@pytest.mark.parametrize("who", ["owner", "ws_admin_a", "member_a", "guest_a"])
def test_admins_and_members_reach_every_endpoint(world, url, base, who):
    client = client_for(getattr(world, who), base)
    listed = client.get(url("widgets/", base))
    assert listed.status_code == 200
    assert [w["key"] for w in listed.data["results"]] == KEYS
    for key in KEYS:
        assert client.get(url(f"widgets/{key}/", base)).status_code == 200, key
    assert client.get(url("layout/", base)).status_code == 200


@pytest.mark.parametrize("base", BASES)
def test_workspace_guests_are_refused(world, url, base):
    client = client_for(world.ws_guest, base)
    assert client.get(url("widgets/", base)).status_code == 403
    assert client.get(url("widgets/throughput/", base)).status_code == 403
    assert client.get(url("layout/", base)).status_code == 403
    assert client.put(url("layout/", base), {"widgets": []}, format="json").status_code == 403
    assert client.delete(url("layout/", base)).status_code == 403


@pytest.mark.parametrize("base", BASES)
def test_people_outside_the_workspace_are_refused(world, url, base, other_workspace):
    client = client_for(other_workspace["owner"], base)
    assert client.get(url("widgets/", base)).status_code == 403
    assert client.get(url("widgets/throughput/", base)).status_code == 403
    assert client.get(url("layout/", base)).status_code == 403


def test_a_removed_member_is_refused(world, url):
    from plane.db.models import WorkspaceMember

    WorkspaceMember.objects.filter(member=world.member_a).update(is_active=False)
    assert token_client(world.member_a).get(url("widgets/throughput/")).status_code == 403


@pytest.mark.parametrize("base", BASES)
def test_anonymous_callers_are_refused(world, url, base, api_client):
    assert api_client.get(url("widgets/", base)).status_code in (401, 403)
    assert api_client.get(url("layout/", base)).status_code in (401, 403)


def test_a_bot_member_with_a_token_uses_the_dashboard(world, url, create_bot_user):
    from plane.db.models import ProjectMember, WorkspaceMember

    WorkspaceMember.objects.create(workspace=world.workspace, member=create_bot_user, role=15)
    ProjectMember.objects.create(project=world.a, member=create_bot_user, role=15, is_active=True)
    world.item(world.a, "done", completed=at("2026-12-29T00:00"))
    world.item(world.b, "done", completed=at("2026-12-29T00:00"))
    response = token_client(create_bot_user).get(
        url("widgets/throughput/"), {"date_from": "2026-12-28", "date_to": "2027-01-03"}
    )
    assert response.status_code == 200
    assert [(s["label"], s["values"]) for s in response.data["series"]] == [("Alpha", [1])]


def test_the_session_routes_are_not_on_the_public_api_and_back(world, url):
    # A session cookie does not authenticate /api/v1 and a token does not authenticate /api.
    assert session(world.owner).get(url("widgets/", "/api/v1")).status_code in (401, 403)
    assert token_client(world.owner).get(url("widgets/", "/api")).status_code in (401, 403)


def test_session_writes_from_another_origin_are_refused(world, url):
    client = session(world.owner, origin="https://elsewhere.example")
    assert client.put(url("layout/", "/api"), {"widgets": []}, format="json").status_code == 403
    assert client.delete(url("layout/", "/api")).status_code == 403
    assert not DashboardLayout.objects.exists()


def test_a_workspace_slug_that_does_not_exist(world, api_key_client):
    assert api_key_client.get("/api/v1/workspaces/nope/dashboard/widgets/").status_code in (403, 404)


# --------------------------------------------------------------------------- widgets


def test_the_widget_list_describes_parameters(world, url, api_key_client):
    widgets = {w["key"]: w for w in api_key_client.get(url("widgets/")).data["results"]}
    throughput = widgets["throughput"]
    assert throughput["title"] == "Throughput"
    assert throughput["chart"] == "stacked_bar" and throughput["unit"] == "items"
    assert throughput["sizes"] == ["S", "M", "L"] and throughput["min_role"] == "member"
    assert [p["name"] for p in throughput["params"]] == ["range", "date_from", "date_to", "project_ids", "group_by"]
    assert throughput["params"][0] == {
        "name": "range",
        "type": "choice",
        "choices": ["4w", "12w", "26w", "52w"],
        "default": "12w",
    }
    assert {"name": "limit", "type": "integer", "min": 1, "max": 50, "default": 10} in widgets["customer_health"][
        "params"
    ]
    assert [p["name"] for p in widgets["work_aging"]["params"]] == ["project_ids", "group_by"]


def test_an_unknown_widget_is_404(world, url, api_key_client):
    response = api_key_client.get(url("widgets/nope/"))
    assert response.status_code == 404
    assert response.data["code"] == "WIDGET_NOT_FOUND"


@pytest.mark.parametrize(
    ("query", "field"),
    [
        ({"range": "3w"}, "range"),
        ({"date_from": "2026-13-01"}, "date_from"),
        ({"date_to": "tomorrow"}, "date_to"),
        ({"date_from": "2027-01-10", "date_to": "2027-01-01"}, "date_from"),
        ({"date_from": "2025-01-01", "date_to": "2026-12-31"}, "date_to"),
        ({"project_ids": "not-a-uuid"}, "project_ids"),
        ({"group_by": "assignee"}, "group_by"),
    ],
)
def test_bad_parameters_are_400_with_the_field_named(world, url, api_key_client, query, field):
    response = api_key_client.get(url("widgets/throughput/"), query)
    assert response.status_code == 400
    assert response.data["code"] == "INVALID_PARAMS"
    assert field in response.data["errors"]


@pytest.mark.parametrize("limit", ["0", "51", "ten", "1.5"])
def test_a_bad_limit_is_400(world, url, api_key_client, limit):
    response = api_key_client.get(url("widgets/customer_health/"), {"limit": limit})
    assert response.status_code == 400 and "limit" in response.data["errors"]


def test_a_query_may_carry_parameters_a_widget_does_not_take(world, url, api_key_client):
    # One set of controls for every widget: work aging ignores the range, customer health the grouping.
    assert api_key_client.get(url("widgets/work_aging/"), {"range": "4w"}).status_code == 200
    assert api_key_client.get(url("widgets/customer_health/"), {"group_by": "x"}).status_code == 200


def test_project_ids_may_repeat_or_be_comma_separated(world, url, api_key_client):
    world.item(world.a, "done", completed=at("2026-12-29T00:00"))
    world.item(world.b, "done", completed=at("2026-12-29T00:00"))
    span = {"date_from": "2026-12-28", "date_to": "2027-01-03"}
    repeated = api_key_client.get(
        url("widgets/throughput/") + f"?project_ids={world.a.id}&project_ids={world.b.id}", span
    )
    comma = api_key_client.get(url("widgets/throughput/"), {"project_ids": f"{world.a.id},{world.b.id}", **span})
    single = api_key_client.get(url("widgets/throughput/"), {"project_ids": str(world.a.id), **span})
    assert len(repeated.data["series"]) == len(comma.data["series"]) == 2
    assert [s["label"] for s in single.data["series"]] == ["Alpha"]


def test_the_endpoint_caches_and_refresh_recomputes(world, url, api_key_client, settings):
    settings.DASHBOARD_CACHE_SECONDS = 60
    span = {"date_from": "2026-12-28", "date_to": "2027-01-03"}
    assert api_key_client.get(url("widgets/throughput/"), span).data["cached"] is False
    world.item(world.a, "done", completed=at("2026-12-29T00:00"))
    stale = api_key_client.get(url("widgets/throughput/"), span).data
    assert stale["cached"] is True and stale["series"] == []
    fresh = api_key_client.get(url("widgets/throughput/"), {**span, "refresh": "true"}).data
    assert fresh["cached"] is False and fresh["series"][0]["values"] == [1]


# --------------------------------------------------------------------------- query counts


def _seed(world, n):
    """n of everything in both projects, spread over weeks."""
    customer = world.customer(f"C{n}")
    for i in range(n):
        for project in (world.a, world.b):
            when = at("2026-12-01T10:00") + timedelta(days=3 * i)
            done = world.item(project, "done", created=when - timedelta(days=2), completed=when, priority="high")
            world.started(done, when - timedelta(days=1))
            world.item(project, "todo", created=when)
            world.log(done, 15, world.member_a, when)
            world.job(done, created=when, outcome="fixed", run=timedelta(seconds=30))
            world.request(customer, f"R{i}", when)
            world.link(customer, done)


def _queries(world, user, key, params):
    with CaptureQueriesContext(connection) as ctx:
        services.compute(world.scope(user), WIDGETS[key], dict(params), refresh=True)
    return len(ctx.captured_queries)


@pytest.mark.parametrize("key", KEYS)
def test_a_widget_costs_the_same_queries_for_one_row_or_many(world, key):
    params = {"date_from": "2026-11-30", "date_to": "2027-02-28"}
    _seed(world, 1)
    few = _queries(world, world.owner, key, params)
    _seed(world, 12)
    many = _queries(world, world.owner, key, params)
    assert few == many
    # The scope (workspace role and memberships) plus at most three aggregate queries.
    assert many <= 6, many


# --------------------------------------------------------------------------- layout


@pytest.mark.parametrize("base", BASES)
def test_a_new_person_gets_the_default_layout(world, url, base):
    response = client_for(world.member_a, base).get(url("layout/", base))
    assert response.status_code == 200
    assert response.data["is_default"] is True and response.data["updated_at"] is None
    assert [w["widget"] for w in response.data["widgets"]] == KEYS
    assert {w["size"] for w in response.data["widgets"]} <= {"S", "M", "L"}


@pytest.mark.parametrize("base", BASES)
def test_save_read_and_reset_a_layout(world, url, base):
    client = client_for(world.member_a, base)
    layout = [
        {"id": "x1", "widget": "coding_activity", "size": "L", "params": {"range": "4w", "group_by": "agent"}},
        {"id": "x2", "widget": "throughput", "size": "S", "params": {"project_ids": [str(world.a.id)]}},
        {"widget": "customer_health", "params": {"limit": "5"}},
    ]
    saved = client.put(url("layout/", base), {"widgets": layout}, format="json")
    assert saved.status_code == 200, saved.data
    assert saved.data["is_default"] is False
    widgets = saved.data["widgets"]
    assert widgets[0] == layout[0]
    assert widgets[1] == layout[1]
    # A missing id is made up, a missing size is the widget's default, and the limit is stored as a number.
    assert widgets[2]["id"] and widgets[2]["size"] == "L" and widgets[2]["params"] == {"limit": 5}
    assert client.get(url("layout/", base)).data["widgets"] == widgets
    # Saving again replaces the layout (one row per person and workspace).
    client.put(url("layout/", base), {"widgets": [layout[1]]}, format="json")
    assert [w["id"] for w in client.get(url("layout/", base)).data["widgets"]] == ["x2"]
    assert DashboardLayout.objects.filter(user=world.member_a).count() == 1
    # An empty layout is a layout.
    empty = client.put(url("layout/", base), {"widgets": []}, format="json")
    assert empty.data == {**empty.data, "widgets": [], "is_default": False}
    reset = client.delete(url("layout/", base))
    assert reset.status_code == 200 and reset.data["is_default"] is True
    assert not DashboardLayout.all_objects.filter(user=world.member_a).exists()


def test_layouts_are_per_person_and_per_workspace(world, url, other_workspace):
    from plane.db.models import WorkspaceMember

    token_client(world.member_a).put(url("layout/"), {"widgets": [{"id": "a", "widget": "throughput"}]}, format="json")
    assert token_client(world.member_b).get(url("layout/")).data["is_default"] is True
    WorkspaceMember.objects.create(workspace=other_workspace["workspace"], member=world.member_a, role=15)
    other = f"/api/v1/workspaces/{other_workspace['workspace'].slug}/dashboard/layout/"
    assert token_client(world.member_a).get(other).data["is_default"] is True


@pytest.mark.parametrize(
    ("widgets", "field"),
    [
        ("nope", "widgets"),
        ([{"widget": "nope"}], "widgets[0].widget"),
        ([{"widget": "throughput", "size": "XL"}], "widgets[0].size"),
        ([{"widget": "throughput", "params": {"group_by": "x"}}], "widgets[0].params.group_by"),
        ([{"widget": "throughput", "params": {"limit": 3}}], "widgets[0].params.limit"),
        ([{"widget": "work_aging", "params": {"range": "4w"}}], "widgets[0].params.range"),
        ([{"widget": "throughput", "params": {"project_ids": ["x"]}}], "widgets[0].params.project_ids"),
        ([{"widget": "throughput", "params": "4w"}], "widgets[0].params.params"),
        ([{"widget": "throughput", "colour": "red"}], "widgets[0]"),
        ([{"id": 7, "widget": "throughput"}], "widgets[0].id"),
        ([{"id": "a", "widget": "throughput"}, {"id": "a", "widget": "cycle_time"}], "widgets[1].id"),
        ([{"widget": "throughput"}] * 25, "widgets"),
        (["throughput"], "widgets[0]"),
        # Lists or objects where text belongs were a 500 (unhashable) or stored as given.
        ([{"widget": ["throughput"]}], "widgets[0].widget"),
        ([{"widget": {"key": "throughput"}}], "widgets[0].widget"),
        ([{"widget": "throughput", "params": {"range": {"weeks": 4}}}], "widgets[0].params.range"),
        ([{"widget": "throughput", "params": {"range": ["4w"]}}], "widgets[0].params.range"),
        ([{"widget": "throughput", "params": {"group_by": ["project"]}}], "widgets[0].params.group_by"),
        ([{"widget": "throughput", "params": {"date_from": ["2026-01-01"]}}], "widgets[0].params.date_from"),
    ],
)
def test_an_invalid_layout_is_400_and_nothing_is_saved(world, url, api_key_client, widgets, field):
    response = api_key_client.put(url("layout/"), {"widgets": widgets}, format="json")
    assert response.status_code == 400
    assert response.data["code"] == "INVALID_LAYOUT"
    assert field in response.data["errors"], response.data["errors"]
    assert not DashboardLayout.objects.exists()


def test_a_layout_without_widgets_is_400(world, url, api_key_client):
    response = api_key_client.put(url("layout/"), {"layout": []}, format="json")
    assert response.status_code == 400 and "widgets" in response.data["errors"]


def test_a_stored_widget_that_no_longer_exists_is_left_out(world, url, api_key_client):
    DashboardLayout.objects.create(
        workspace=world.workspace,
        user=world.owner,
        widgets=[
            {"id": "a", "widget": "retired", "size": "M", "params": {}},
            {"id": "b", "widget": "throughput", "size": "M", "params": {}},
        ],
    )
    assert [w["id"] for w in api_key_client.get(url("layout/")).data["widgets"]] == ["b"]


def test_methods_the_routes_do_not_have(world, url, api_key_client):
    assert api_key_client.post(url("layout/"), {}, format="json").status_code == 405
    assert api_key_client.post(url("widgets/throughput/"), {}, format="json").status_code == 405
