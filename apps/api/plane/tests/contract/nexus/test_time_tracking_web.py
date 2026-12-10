# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""What the web app's time tracking screens need: the day a log is for (`logged_on`), the caller's own time across
the workspace (`my-worklogs/`), the project time report (`worklog-report/`), and the session routes under /api/
that mirror /api/v1/."""

from datetime import timedelta
from uuid import uuid4

import pytest
from django.db import connection
from django.utils import timezone
from rest_framework.test import APIClient

from plane.db.models import ProjectMember, User, WorkspaceMember
from plane.db.models.api import APIToken
from plane.nexus.models import WorkItemWorkLog

from .conftest import ADMIN, GUEST, MEMBER
from .test_work_item_support import make_issue, make_project

LOG = "plane.models.work_items.WorkItemWorkLog"


def logs_url(project_url, issue, log=None):
    return project_url(f"work-items/{issue.id}/worklogs/" + (f"{log}/" if log else ""))


def today():
    return timezone.now().date()


def log(issue, user, minutes, day=None, note=""):
    return WorkItemWorkLog.objects.create(
        issue=issue,
        project=issue.project,
        workspace=issue.workspace,
        logged_by=user,
        duration=minutes,
        logged_on=day or today(),
        description=note,
    )


def _browser(user, origin="http://testserver") -> APIClient:
    """A real session, as the web app has: login cookie, and the app's own origin on writes."""
    client = APIClient(HTTP_ORIGIN=origin)
    client.force_login(user)
    return client


@pytest.fixture
def app_url(workspace):
    return lambda suffix="": f"/api/workspaces/{workspace.slug}/{suffix}"


@pytest.mark.contract
class TestLoggedOn:
    def test_defaults_to_today_and_round_trips(self, client, project_url, project, sdk):
        issue = make_issue(project)
        res = client.post(logs_url(project_url, issue), {"duration": 30}, format="json")
        assert res.status_code == 201, res.data
        assert sdk(LOG, res.data)["logged_on"] == today().isoformat()

        day = (today() - timedelta(days=3)).isoformat()
        res = client.post(logs_url(project_url, issue), {"duration": 15, "logged_on": day}, format="json")
        assert res.status_code == 201 and res.data["logged_on"] == day
        older = res.data["id"]

        # Newest day first, then newest row.
        assert [row["logged_on"] for row in client.get(logs_url(project_url, issue)).data] == [
            today().isoformat(),
            day,
        ]
        moved = (today() - timedelta(days=1)).isoformat()
        res = client.patch(logs_url(project_url, issue, older), {"logged_on": moved}, format="json")
        assert res.status_code == 200 and res.data["logged_on"] == moved and res.data["duration"] == 15

    @pytest.mark.parametrize("bad", ["yesterday", "2026-13-01", ""])
    def test_rejects_a_malformed_day(self, client, project_url, project, bad):
        res = client.post(logs_url(project_url, make_issue(project)), {"duration": 5, "logged_on": bad}, format="json")
        assert res.status_code == 400 and "logged_on" in res.data

    def test_rejects_the_future_but_allows_tomorrow(self, client, project_url, project):
        issue = make_issue(project)
        tomorrow = (today() + timedelta(days=1)).isoformat()
        later = (today() + timedelta(days=2)).isoformat()
        assert client.post(logs_url(project_url, issue), {"duration": 5, "logged_on": tomorrow}).status_code == 201
        res = client.post(logs_url(project_url, issue), {"duration": 5, "logged_on": later}, format="json")
        assert res.status_code == 400 and "logged_on" in res.data

    def test_a_writer_that_predates_the_column_still_inserts(self, project):
        # During a deploy the API may still run the old code after the migration has run: its INSERT leaves
        # logged_on out, and the database default fills it in instead of the NOT NULL column refusing the row.
        issue = make_issue(project)
        log_id = uuid4()
        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO nexus_work_logs (id, created_at, updated_at, issue_id, project_id, workspace_id, "
                "description, duration) VALUES (%s, now(), now(), %s, %s, %s, '', 5)",
                [log_id, issue.id, project.id, project.workspace_id],
            )
        assert WorkItemWorkLog.objects.get(pk=log_id).logged_on == today()


@pytest.fixture
def team(make_user, workspace, project, create_user):
    """The admin (create_user), a member and a restricted guest in the project, plus a member of another project."""
    member, member_api = make_user(MEMBER, workspace=workspace, project=project)
    guest, guest_api = make_user(GUEST, workspace=workspace, project=project)
    elsewhere, elsewhere_api = make_user(MEMBER, workspace=workspace)
    return {
        "admin": create_user,
        "member": (member, member_api),
        "guest": (guest, guest_api),
        "elsewhere": (elsewhere, elsewhere_api),
    }


@pytest.mark.contract
class TestMyWorkLogs:
    def test_own_time_across_projects_in_the_range(self, team, workspace, project, ws_url, create_user):
        member, member_api = team["member"]
        other_project = make_project(workspace, create_user)
        ProjectMember.objects.create(project=other_project, member=member, role=MEMBER, is_active=True)
        a, b = make_issue(project, "Checkout"), make_issue(other_project, "Docs")
        mine_today = log(a, member, 90, note="pairing")
        mine_earlier = log(b, member, 30, day=today() - timedelta(days=2))
        log(a, member, 45, day=today() - timedelta(days=10))  # outside the default 7 days
        log(a, create_user, 60)  # someone else's

        res = member_api.get(ws_url("my-worklogs/"))
        assert res.status_code == 200, res.data
        assert res.data["date_from"] == today() - timedelta(days=6) and res.data["date_to"] == today()
        assert res.data["total_duration"] == 120 and res.data["entry_count"] == 2 and res.data["truncated"] is False
        assert [row["id"] for row in res.data["results"]] == [str(mine_today.id), str(mine_earlier.id)]
        first = res.data["results"][0]
        assert first["description"] == "pairing" and first["logged_by"] == str(member.id)
        assert first["work_item"] == {
            "id": str(a.id),
            "name": "Checkout",
            "sequence_id": a.sequence_id,
            "project_id": str(project.id),
            "project_identifier": project.identifier,
        }

        res = member_api.get(
            ws_url("my-worklogs/"),
            {"date_from": (today() - timedelta(days=30)).isoformat(), "date_to": today().isoformat()},
        )
        assert res.data["total_duration"] == 165 and res.data["entry_count"] == 3

    def test_work_items_no_longer_visible_drop_out(self, team, project, ws_url):
        member, member_api = team["member"]
        issue = make_issue(project)
        log(issue, member, 20)
        ProjectMember.objects.filter(project=project, member=member).update(is_active=False)
        assert member_api.get(ws_url("my-worklogs/")).data["results"] == []
        ProjectMember.objects.filter(project=project, member=member).update(is_active=True)
        issue.delete()
        assert member_api.get(ws_url("my-worklogs/")).data["entry_count"] == 0

    def test_restricted_guest_sees_time_on_their_own_items_only(self, team, project, ws_url):
        guest, guest_api = team["guest"]
        own, other = make_issue(project, creator=guest), make_issue(project)
        log(own, guest, 10)
        log(other, guest, 20)  # logged while they were a member, say
        res = guest_api.get(ws_url("my-worklogs/"))
        assert res.status_code == 200 and res.data["total_duration"] == 10

    @pytest.mark.parametrize(
        "params, message",
        [
            ({"date_from": "last week"}, "date_from"),
            ({"date_to": "2026-02-30"}, "date_to"),
            ({"date_from": "2026-03-02", "date_to": "2026-03-01"}, "after"),
            ({"date_from": "2025-01-01", "date_to": "2026-03-01"}, "366"),
            ({"date_from": "0001-01-02", "date_to": "9999-12-31"}, "366"),
        ],
    )
    def test_range_validation(self, client, ws_url, params, message):
        res = client.get(ws_url("my-worklogs/"), params)
        assert res.status_code == 400 and message in res.data["error"]

    def test_a_range_at_the_start_of_the_calendar_is_not_an_error(self, client, ws_url):
        # The default week before date_to would start before year 1.
        res = client.get(ws_url("my-worklogs/"), {"date_to": "0001-01-02"})
        assert res.status_code == 200 and str(res.data["date_from"]) == "0001-01-01"

    def test_only_from_given_runs_to_today_or_that_day(self, client, ws_url):
        start = (today() - timedelta(days=3)).isoformat()
        res = client.get(ws_url("my-worklogs/"), {"date_from": start})
        assert res.status_code == 200 and str(res.data["date_to"]) == today().isoformat()
        tomorrow = today() + timedelta(days=1)
        res = client.get(ws_url("my-worklogs/"), {"date_from": tomorrow.isoformat()})
        assert res.data["date_from"] == res.data["date_to"] == tomorrow

    def test_other_workspaces_and_outsiders(self, team, project, ws_url, outsider_client, make_user):
        member, member_api = team["member"]
        log(make_issue(project), member, 15)
        assert outsider_client.get(ws_url("my-worklogs/")).status_code == 403
        # A user of another workspace with their own time there sees none of this one.
        stranger = User.objects.create(email=f"{uuid4().hex[:8]}@x.com", username=uuid4().hex[:12])
        assert _browser(stranger).get(f"/api/workspaces/{project.workspace.slug}/my-worklogs/").status_code == 403
        assert APIClient().get(ws_url("my-worklogs/")).status_code in (401, 403)

    def test_truncates_entries_but_not_totals(self, team, project, ws_url, monkeypatch):
        from plane.nexus.views import work_item as views

        member, member_api = team["member"]
        issue = make_issue(project)
        for minutes in (5, 6, 7):
            log(issue, member, minutes)
        monkeypatch.setattr(views, "REPORT_MAX_ENTRIES", 2)
        res = member_api.get(ws_url("my-worklogs/"))
        assert res.data["truncated"] is True and len(res.data["results"]) == 2
        assert res.data["total_duration"] == 18 and res.data["entry_count"] == 3


@pytest.mark.contract
class TestProjectReport:
    def test_totals_by_member_and_work_item(self, team, project, project_url, create_user):
        member, member_api = team["member"]
        a, b = make_issue(project, "Alpha"), make_issue(project, "Beta")
        log(a, member, 60)
        log(a, create_user, 30, day=today() - timedelta(days=1))
        log(b, member, 15)
        log(b, member, 500, day=today() - timedelta(days=40))  # outside the range
        gone = make_issue(project, "Gone")
        log(gone, member, 999)
        gone.delete()
        log(make_issue(make_project(project.workspace, create_user)), member, 77)  # another project

        res = member_api.get(project_url("worklog-report/"))
        assert res.status_code == 200, res.data
        body = res.data
        assert body["project_id"] == str(project.id) and body["total_duration"] == 105 and body["entry_count"] == 3
        assert "entries" not in body
        assert body["by_member"] == [
            {"member_id": str(member.id), "duration": 75, "entry_count": 2},
            {"member_id": str(create_user.id), "duration": 30, "entry_count": 1},
        ]
        alpha, beta = body["by_work_item"]
        assert alpha["work_item"]["id"] == str(a.id) and alpha["work_item"]["name"] == "Alpha"
        assert alpha["work_item"]["project_identifier"] == project.identifier
        assert alpha["duration"] == 90 and alpha["entry_count"] == 2
        assert alpha["members"] == [
            {"member_id": str(member.id), "duration": 60},
            {"member_id": str(create_user.id), "duration": 30},
        ]
        assert beta["duration"] == 15 and beta["members"] == [{"member_id": str(member.id), "duration": 15}]

    def test_member_filter_and_entries(self, team, project, project_url, create_user):
        member, member_api = team["member"]
        issue = make_issue(project)
        log(issue, member, 60, note="design")
        log(issue, create_user, 30)
        res = member_api.get(project_url("worklog-report/"), {"member_id": str(member.id), "include_entries": "true"})
        assert res.data["total_duration"] == 60 and res.data["truncated"] is False
        assert [(row["duration"], row["description"]) for row in res.data["entries"]] == [(60, "design")]
        assert res.data["entries"][0]["work_item"]["sequence_id"] == issue.sequence_id
        res = member_api.get(project_url("worklog-report/"), {"member_id": "nobody"})
        assert res.status_code == 400 and "member_id" in res.data["error"]

    def test_deleted_user_shows_as_unknown(self, team, project, project_url):
        member, member_api = team["member"]
        log(make_issue(project), None, 12)
        assert member_api.get(project_url("worklog-report/")).data["by_member"] == [
            {"member_id": None, "duration": 12, "entry_count": 1}
        ]

    def test_roles(self, team, project, project_url, outsider_client):
        guest, guest_api = team["guest"]
        member, _ = team["member"]
        own, other = make_issue(project, creator=guest), make_issue(project)
        log(own, member, 5)
        log(other, member, 7)
        # A restricted guest sees the time on their own work items only, as the summary.
        assert guest_api.get(project_url("worklog-report/")).data["total_duration"] == 5
        project.guest_view_all_features = True
        project.save()
        assert guest_api.get(project_url("worklog-report/")).data["total_duration"] == 12
        # Not in the project, or not in the workspace.
        assert team["elsewhere"][1].get(project_url("worklog-report/")).status_code == 403
        assert outsider_client.get(project_url("worklog-report/")).status_code == 403

    def test_range_validation(self, client, project_url):
        res = client.get(project_url("worklog-report/"), {"date_from": "2026-01-10", "date_to": "2026-01-01"})
        assert res.status_code == 400

    def test_foreign_project_is_404(self, client, outsider_client, workspace):
        from plane.db.models import Project, Workspace

        owner = User.objects.create(email=f"{uuid4().hex[:8]}@x.com", username=uuid4().hex[:12])
        other_ws = Workspace.objects.create(name="Else", slug=f"else-{uuid4().hex[:6]}", owner=owner)
        foreign = Project.objects.create(name="F", identifier="FF", workspace=other_ws)
        res = client.get(f"/api/v1/workspaces/{workspace.slug}/projects/{foreign.id}/worklog-report/")
        assert res.status_code in (403, 404)


@pytest.mark.contract
class TestTimeTrackingSessionRoutes:
    def test_every_route_on_the_session(self, create_user, workspace, project, app_url):
        browser = _browser(create_user)
        issue = make_issue(project)
        url = app_url(f"projects/{project.id}/work-items/{issue.id}/worklogs/")
        res = browser.post(
            url, {"duration": 45, "description": "review", "logged_on": today().isoformat()}, format="json"
        )
        assert res.status_code == 201, res.data
        log_id = res.data["id"]
        assert [row["id"] for row in browser.get(url).data] == [log_id]
        assert browser.patch(f"{url}{log_id}/", {"duration": 50}, format="json").data["duration"] == 50
        assert browser.get(app_url(f"projects/{project.id}/total-worklogs/")).data == [
            {"issue_id": str(issue.id), "duration": 50}
        ]
        report = browser.get(app_url(f"projects/{project.id}/worklog-report/"), {"include_entries": "1"}).data
        assert report["total_duration"] == 50 and [row["id"] for row in report["entries"]] == [log_id]
        mine = browser.get(app_url("my-worklogs/")).data
        assert mine["total_duration"] == 50 and mine["results"][0]["work_item"]["id"] == str(issue.id)
        assert browser.delete(f"{url}{log_id}/").status_code == 204
        assert browser.get(url).data == []

    def test_writes_from_another_origin_are_refused(self, create_user, project, app_url):
        issue = make_issue(project)
        browser = _browser(create_user, origin="https://elsewhere.example")
        url = app_url(f"projects/{project.id}/work-items/{issue.id}/worklogs/")
        assert browser.post(url, {"duration": 5}, format="json").status_code == 403
        assert not WorkItemWorkLog.objects.exists()
        assert browser.get(url).status_code == 200

    def test_session_and_token_do_not_cross_mounts(self, client, create_user, app_url, ws_url):
        assert client.get(app_url("my-worklogs/")).status_code in (401, 403)
        assert _browser(create_user).get(ws_url("my-worklogs/")).status_code in (401, 403)

    def test_roles_match_the_public_api(self, team, project, app_url):
        member, _ = team["member"]
        guest, _ = team["guest"]
        elsewhere, _ = team["elsewhere"]
        issue = make_issue(project, creator=guest)
        url = app_url(f"projects/{project.id}/work-items/{issue.id}/worklogs/")
        res = _browser(member).post(url, {"duration": 25}, format="json")
        assert res.status_code == 201
        log_id = res.data["id"]
        # Guests read their own work items' time but log none; others' logs are the author's or an admin's.
        assert _browser(guest).get(url).status_code == 200
        assert _browser(guest).post(url, {"duration": 5}, format="json").status_code == 403
        assert _browser(guest).patch(f"{url}{log_id}/", {"duration": 1}, format="json").status_code == 403
        assert _browser(elsewhere).get(url).status_code == 403
        assert _browser(elsewhere).get(app_url(f"projects/{project.id}/worklog-report/")).status_code == 403
        assert _browser(elsewhere).get(app_url("my-worklogs/")).status_code == 200

    def test_bot_member_uses_the_public_api_like_a_member(
        self, workspace, project, project_url, ws_url, create_bot_user
    ):
        WorkspaceMember.objects.create(workspace=workspace, member=create_bot_user, role=MEMBER)
        token = APIToken.objects.create(user=create_bot_user, label="bot", token=f"tok-{uuid4().hex}")
        bot = APIClient()
        bot.credentials(HTTP_X_API_KEY=token.token)
        issue = make_issue(project)
        # Not in the project yet: no logging, no report.
        assert bot.post(logs_url(project_url, issue), {"duration": 5}, format="json").status_code == 403
        assert bot.get(project_url("worklog-report/")).status_code == 403
        ProjectMember.objects.create(project=project, member=create_bot_user, role=MEMBER, is_active=True)
        res = bot.post(logs_url(project_url, issue), {"duration": 5, "logged_on": today().isoformat()}, format="json")
        assert res.status_code == 201
        assert bot.get(ws_url("my-worklogs/")).data["total_duration"] == 5
        assert bot.get(project_url("worklog-report/")).data["by_member"][0]["member_id"] == str(create_bot_user.id)

    def test_admin_changes_anyones_log_on_the_session(self, team, project, app_url, create_user):
        member, _ = team["member"]
        issue = make_issue(project)
        entry = log(issue, member, 30)
        url = app_url(f"projects/{project.id}/work-items/{issue.id}/worklogs/{entry.id}/")
        assert _browser(create_user).patch(url, {"duration": 40}, format="json").status_code == 200
        assert ADMIN == WorkspaceMember.objects.get(workspace=project.workspace, member=create_user).role
