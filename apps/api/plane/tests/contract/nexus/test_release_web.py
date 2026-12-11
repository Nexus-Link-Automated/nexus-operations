# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""What the web app's Initiatives, Releases and Milestones screens need from the release API.

Progress counts, the `work_item_id` filter on each list, the linked work items' state, drafting
a changelog from a release's work items, unlinking only what the caller can see, and the
session routes under /api/ that mirror /api/v1/.
"""

from uuid import uuid4

import pytest
from django.utils import timezone
from rest_framework.test import APIClient

from plane.db.models import Issue, Project, ProjectMember, State, User, Workspace, WorkspaceMember
from plane.db.models.api import APIToken
from plane.nexus.models import (
    Initiative,
    InitiativeProject,
    InitiativeWorkItem,
    Milestone,
    MilestoneWorkItem,
    Release,
    ReleaseChangelog,
    ReleaseLabel,
    ReleaseTag,
    ReleaseWorkItem,
)

from .conftest import GUEST, MEMBER
from .test_work_item_support import make_issue, make_project

R = "plane.models.releases."
MS = "plane.models.milestones."
IN = "plane.models.initiatives."
GROUPS = ("backlog", "unstarted", "started", "completed", "cancelled")


def counts(total=0, **groups):
    return {"total": total, **{group: groups.get(group, 0) for group in GROUPS}}


@pytest.fixture
def states(project, workspace):
    """One state per group in the project (the fixture's "Todo" is the unstarted one)."""
    found = {"unstarted": State.objects.get(project=project, group="unstarted")}
    for group in ("backlog", "started", "completed", "cancelled"):
        found[group] = State.objects.create(
            name=group.title(), group=group, project=project, workspace=workspace, color="#123456"
        )
    return found


@pytest.fixture
def items(project, states):
    """Five work items: two completed, one started, one backlog, one cancelled."""
    return [
        make_issue(project, "Login page", state=states["completed"]),
        make_issue(project, "Signup <b>flow</b>", state=states["completed"]),
        make_issue(project, "Billing", state=states["started"]),
        make_issue(project, "Docs", state=states["backlog"]),
        make_issue(project, "Dropped", state=states["cancelled"]),
    ]


@pytest.fixture
def stranger(make_user, workspace):
    """A workspace member who is in no project, so sees none of the project's work items."""
    return make_user(MEMBER, workspace=workspace)[1]


@pytest.fixture
def foreign_issue(db):
    owner = User.objects.create(email=f"{uuid4().hex[:8]}@x.com", username=uuid4().hex[:12])
    ws = Workspace.objects.create(name="Elsewhere", slug=f"else-{uuid4().hex[:6]}", owner=owner)
    project = Project.objects.create(name="Else", identifier="EL", workspace=ws)
    return Issue.objects.create(name="Foreign", project=project, workspace=ws)


def link_release(release, issues):
    for issue in issues:
        ReleaseWorkItem.objects.create(release=release, issue=issue, workspace_id=release.workspace_id)


def link_initiative(initiative, issues):
    for issue in issues:
        InitiativeWorkItem.objects.create(initiative=initiative, issue=issue, workspace_id=initiative.workspace_id)


def link_milestone(milestone, issues):
    for issue in issues:
        MilestoneWorkItem.objects.create(
            milestone=milestone, issue=issue, project_id=milestone.project_id, workspace_id=milestone.workspace_id
        )


def ids(res):
    return [str(row["id"]) for row in res.data["results"]]


# ---------------------------------------------------------------- progress


@pytest.mark.contract
class TestProgress:
    def test_release_progress_counts_state_groups(self, client, ws_url, workspace, items, sdk):
        release = Release.objects.create(workspace=workspace, name="v1")
        empty = Release.objects.create(workspace=workspace, name="v2")
        link_release(release, items)
        expected = counts(5, completed=2, started=1, backlog=1, cancelled=1)

        res = client.get(ws_url("releases/"))
        assert res.status_code == 200
        sdk(R + "PaginatedReleaseResponse", res.data)
        by_id = {str(row["id"]): row["progress"] for row in res.data["results"]}
        assert by_id == {str(release.id): expected, str(empty.id): counts()}

        res = client.get(ws_url(f"releases/{release.id}/"))
        assert sdk(R + "Release", res.data)["progress"] == expected
        res = client.patch(ws_url(f"releases/{release.id}/"), {"name": "v1.0"}, format="json")
        assert res.data["progress"] == expected
        res = client.post(ws_url("releases/"), {"name": "v3"}, format="json")
        assert res.status_code == 201 and res.data["progress"] == counts()

    def test_milestone_progress(self, client, project_url, workspace, project, items, sdk):
        milestone = Milestone.objects.create(workspace=workspace, project=project, title="M1")
        link_milestone(milestone, items[:3])
        expected = counts(3, completed=2, started=1)
        res = client.get(project_url("milestones/"))
        assert res.status_code == 200
        sdk(MS + "PaginatedMilestoneResponse", res.data)
        assert res.data["results"][0]["progress"] == expected
        assert sdk(MS + "Milestone", client.get(project_url(f"milestones/{milestone.id}/")).data)["progress"] == (
            expected
        )
        res = client.patch(project_url(f"milestones/{milestone.id}/"), {"title": "M"}, format="json")
        assert res.data["progress"] == expected and res.data["title"] == "M"
        res = client.post(project_url("milestones/"), {"title": "M2"}, format="json")
        assert res.status_code == 201 and res.data["progress"] == counts()

    def test_initiative_progress(self, client, ws_url, workspace, items, sdk):
        initiative = Initiative.objects.create(workspace=workspace, name="Grow")
        link_initiative(initiative, items[2:])
        expected = counts(3, started=1, backlog=1, cancelled=1)
        res = client.get(ws_url("initiatives/"))
        sdk(IN + "PaginatedInitiativeResponse", res.data)
        assert res.data["results"][0]["progress"] == expected
        assert sdk(IN + "Initiative", client.get(ws_url(f"initiatives/{initiative.id}/")).data)["progress"] == expected
        res = client.patch(ws_url(f"initiatives/{initiative.id}/"), {"state": "ACTIVE"}, format="json")
        assert res.data["progress"] == expected
        res = client.post(ws_url("initiatives/"), {"name": "New"}, format="json")
        assert res.status_code == 201 and res.data["progress"] == counts()

    def test_progress_counts_only_work_items_the_caller_can_view(
        self, client, make_user, ws_url, workspace, project, items, stranger
    ):
        release = Release.objects.create(workspace=workspace, name="v1")
        initiative = Initiative.objects.create(workspace=workspace, name="Grow")
        link_release(release, items)
        link_initiative(initiative, items)
        assert stranger.get(ws_url(f"releases/{release.id}/")).data["progress"] == counts()
        assert stranger.get(ws_url(f"initiatives/{initiative.id}/")).data["progress"] == counts()
        # A guest without guest_view_all_features counts only what they created.
        guest, guest_api = make_user(GUEST, workspace=workspace, project=project)
        own = make_issue(project, "Mine", creator=guest)
        link_release(release, [own])
        assert guest_api.get(ws_url(f"releases/{release.id}/")).data["progress"] == counts(1, unstarted=1)

    def test_deleted_work_items_are_not_counted(self, client, ws_url, workspace, items):
        release = Release.objects.create(workspace=workspace, name="v1")
        link_release(release, items[:2])
        Issue.all_objects.filter(pk=items[0].pk).update(deleted_at=timezone.now())
        assert client.get(ws_url(f"releases/{release.id}/")).data["progress"] == counts(1, completed=1)


# ---------------------------------------------------------------- work_item_id filter


@pytest.mark.contract
class TestWorkItemFilter:
    def test_releases_of_a_work_item(self, client, ws_url, workspace, items):
        first = Release.objects.create(workspace=workspace, name="v1")
        second = Release.objects.create(workspace=workspace, name="v2")
        Release.objects.create(workspace=workspace, name="v3")
        link_release(first, items[:2])
        link_release(second, items[:1])
        res = client.get(ws_url("releases/"), {"work_item_id": str(items[0].id)})
        assert res.status_code == 200 and set(ids(res)) == {str(first.id), str(second.id)}
        assert res.data["total_count"] == 2
        assert ids(client.get(ws_url("releases/"), {"work_item_id": str(items[1].id)})) == [str(first.id)]
        assert ids(client.get(ws_url("releases/"), {"work_item_id": str(items[4].id)})) == []

    def test_initiatives_of_a_work_item(self, client, ws_url, workspace, items):
        grow = Initiative.objects.create(workspace=workspace, name="Grow")
        Initiative.objects.create(workspace=workspace, name="Other")
        link_initiative(grow, items[:1])
        assert ids(client.get(ws_url("initiatives/"), {"work_item_id": str(items[0].id)})) == [str(grow.id)]

    def test_milestone_of_a_work_item(self, client, project_url, workspace, project, items):
        m1 = Milestone.objects.create(workspace=workspace, project=project, title="M1")
        Milestone.objects.create(workspace=workspace, project=project, title="M2")
        link_milestone(m1, items[:1])
        assert ids(client.get(project_url("milestones/"), {"work_item_id": str(items[0].id)})) == [str(m1.id)]
        assert ids(client.get(project_url("milestones/"), {"work_item_id": str(items[1].id)})) == []

    def test_invalid_id_is_400(self, client, ws_url, project_url):
        for url in (ws_url("releases/"), ws_url("initiatives/"), project_url("milestones/")):
            res = client.get(url, {"work_item_id": "nope"})
            assert res.status_code == 400 and "work_item_id" in res.data["error"]

    def test_a_work_item_the_caller_cannot_view_matches_nothing(
        self, client, ws_url, workspace, items, stranger, foreign_issue
    ):
        release = Release.objects.create(workspace=workspace, name="v1")
        link_release(release, items[:1])
        assert ids(stranger.get(ws_url("releases/"), {"work_item_id": str(items[0].id)})) == []
        assert ids(client.get(ws_url("releases/"), {"work_item_id": str(foreign_issue.id)})) == []
        assert ids(client.get(ws_url("releases/"), {"work_item_id": str(uuid4())})) == []


# ---------------------------------------------------------------- linked work items carry their state


@pytest.mark.contract
class TestLinkedWorkItemState:
    def test_release_work_items(self, client, ws_url, workspace, project, items, states, sdk):
        release = Release.objects.create(workspace=workspace, name="v1")
        link_release(release, items[:1])
        res = client.get(ws_url(f"releases/{release.id}/work-items/"))
        sdk(R + "PaginatedReleaseWorkItemResponse", res.data)
        row = res.data["results"][0]
        assert row["project_identifier"] == "NX"
        assert row["state_name"] == "Completed" and row["state_group"] == "completed"
        assert row["state_color"] == "#123456"

    def test_milestone_work_items(self, client, project_url, workspace, project, items, sdk):
        milestone = Milestone.objects.create(workspace=workspace, project=project, title="M1")
        res = client.post(
            project_url(f"milestones/{milestone.id}/work-items/"), {"issues": [str(items[2].id)]}, format="json"
        )
        assert res.status_code == 201 and res.data[0]["state_group"] == "started"
        res = client.get(project_url(f"milestones/{milestone.id}/work-items/"))
        sdk(MS + "PaginatedMilestoneWorkItemResponse", res.data)
        row = res.data["results"][0]
        assert row["project_identifier"] == "NX" and row["state_name"] == "Started"

    def test_initiative_work_items(self, client, ws_url, workspace, items, sdk):
        initiative = Initiative.objects.create(workspace=workspace, name="Grow")
        res = client.post(
            ws_url(f"initiatives/{initiative.id}/work-items/"), {"work_item_ids": [str(items[3].id)]}, format="json"
        )
        assert res.status_code == 201 and res.data[0]["state_group"] == "backlog"
        res = client.get(ws_url(f"initiatives/{initiative.id}/work-items/"))
        sdk("plane.models.work_items.PaginatedWorkItemResponse", res.data)
        row = res.data["results"][0]
        assert row["project_identifier"] == "NX" and row["state_name"] == "Backlog"
        assert str(row["state"]) == str(items[3].state_id)

    def test_a_work_item_without_a_state(self, client, ws_url, workspace, project):
        issue = make_issue(project, "Stateless")
        Issue.all_objects.filter(pk=issue.pk).update(state=None)
        release = Release.objects.create(workspace=workspace, name="v1")
        link_release(release, [issue])
        row = client.get(ws_url(f"releases/{release.id}/work-items/")).data["results"][0]
        assert row["state_name"] is None and row["state_group"] is None
        assert client.get(ws_url(f"releases/{release.id}/")).data["progress"] == counts(1)


# ---------------------------------------------------------------- changelog drafts


@pytest.mark.contract
class TestGenerateChangelog:
    def url(self, ws_url, release):
        return ws_url(f"releases/{release.id}/changelog/generate/")

    def test_drafts_without_saving(self, client, ws_url, workspace, items):
        release = Release.objects.create(workspace=workspace, name="v1")
        ReleaseChangelog.objects.create(release=release, workspace=workspace, description_html="<p>Mine</p>")
        link_release(release, items)
        res = client.post(self.url(ws_url, release), {}, format="json")
        assert res.status_code == 200, res.data
        html = res.data["description_html"]
        assert res.data["saved"] is False and res.data["work_item_count"] == 5
        # Sections in order, empty groups left out, names escaped.
        assert html.index("<h3>Completed</h3>") < html.index("<h3>In progress</h3>") < html.index("<h3>Planned</h3>")
        assert html.index("<h3>Planned</h3>") < html.index("<h3>Cancelled</h3>")
        assert "NX-2 Signup &lt;b&gt;flow&lt;/b&gt;" in html and "<b>" not in html
        assert "<li><p>NX-1 Login page</p></li>" in html
        assert res.data["description_stripped"].splitlines()[:2] == ["Completed", "NX-1 Login page"]
        doc = res.data["description_json"]
        assert doc["type"] == "doc" and doc["content"][0]["type"] == "heading"
        assert doc["content"][1]["content"][0]["content"][0]["content"][0]["text"] == "NX-1 Login page"
        assert ReleaseChangelog.objects.get(release=release).description_html == "<p>Mine</p>"

    def test_save_replaces_the_changelog(self, client, ws_url, workspace, items, sdk):
        release = Release.objects.create(workspace=workspace, name="v1")
        link_release(release, items[:1])
        res = client.post(self.url(ws_url, release), {"save": True}, format="json")
        assert res.status_code == 200 and res.data["saved"] is True
        changelog = ReleaseChangelog.objects.get(release=release)
        assert changelog.description_html == "<h3>Completed</h3><ul><li><p>NX-1 Login page</p></li></ul>"
        assert changelog.description_stripped == "Completed\nNX-1 Login page"
        res = client.get(ws_url(f"releases/{release.id}/changelog/"))
        assert sdk(R + "ReleaseChangelog", res.data)["changelog"]["description_html"] == changelog.description_html

    def test_validation(self, client, ws_url, workspace, items):
        release = Release.objects.create(workspace=workspace, name="v1")
        res = client.post(self.url(ws_url, release), {}, format="json")
        assert res.status_code == 400 and res.data["code"] == "NO_WORK_ITEMS"
        link_release(release, items[:1])
        res = client.post(self.url(ws_url, release), {"save": "yes"}, format="json")
        assert res.status_code == 400 and "save" in res.data["error"]
        assert client.post(ws_url(f"releases/{uuid4()}/changelog/generate/"), {}, format="json").status_code == 404

    def test_only_work_items_the_caller_can_view(self, client, ws_url, workspace, items, stranger, make_user):
        release = Release.objects.create(workspace=workspace, name="v1")
        link_release(release, items[:1])
        # A member outside the project sees no work items, so there is nothing to draft from.
        res = stranger.post(self.url(ws_url, release), {"save": True}, format="json")
        assert res.status_code == 400 and res.data["code"] == "NO_WORK_ITEMS"
        assert not ReleaseChangelog.objects.filter(release=release).exclude(description_html="<p></p>").exists()

    def test_permissions(self, client, member_client, guest_client, outsider_client, ws_url, workspace, items):
        release = Release.objects.create(workspace=workspace, name="v1")
        link_release(release, items[:1])
        url = self.url(ws_url, release)
        assert member_client.post(url, {}, format="json").status_code == 200
        assert guest_client.post(url, {}, format="json").status_code == 403
        assert outsider_client.post(url, {}, format="json").status_code == 403
        assert APIClient().post(url, {}, format="json").status_code == 401

    def test_another_workspaces_release_404s(self, client, ws_url, foreign_issue):
        other = Release.objects.create(workspace=foreign_issue.workspace, name="Foreign")
        assert client.post(ws_url(f"releases/{other.id}/changelog/generate/"), {}, format="json").status_code == 404


# ---------------------------------------------------------------- unlinking what the caller cannot see


@pytest.mark.contract
class TestUnlinkVisibility:
    def test_release_work_items(self, client, ws_url, workspace, items, stranger):
        release = Release.objects.create(workspace=workspace, name="v1")
        link_release(release, items[:1])
        url = ws_url(f"releases/{release.id}/work-items/")
        assert stranger.delete(url, {"work_item_ids": [str(items[0].id)]}, format="json").status_code == 204
        assert ReleaseWorkItem.objects.filter(release=release).count() == 1
        assert client.delete(url, {"work_item_ids": [str(items[0].id)]}, format="json").status_code == 204
        assert not ReleaseWorkItem.objects.filter(release=release).exists()

    def test_initiative_work_items(self, client, ws_url, workspace, items, stranger):
        initiative = Initiative.objects.create(workspace=workspace, name="Grow")
        link_initiative(initiative, items[:1])
        url = ws_url(f"initiatives/{initiative.id}/work-items/")
        assert stranger.delete(url, {"work_item_ids": [str(items[0].id)]}, format="json").status_code == 204
        assert InitiativeWorkItem.objects.filter(initiative=initiative).count() == 1
        assert client.delete(url, {"work_item_ids": [str(items[0].id)]}, format="json").status_code == 204
        assert not InitiativeWorkItem.objects.filter(initiative=initiative).exists()

    def test_initiative_projects(self, client, member_client, ws_url, workspace, create_user):
        secret = make_project(workspace, create_user)
        secret.network = 0
        secret.save(update_fields=["network"])
        initiative = Initiative.objects.create(workspace=workspace, name="Grow")
        InitiativeProject.objects.create(initiative=initiative, project=secret, workspace=workspace)
        url = ws_url(f"initiatives/{initiative.id}/projects/")
        assert member_client.delete(url, {"project_ids": [str(secret.id)]}, format="json").status_code == 204
        assert InitiativeProject.objects.filter(initiative=initiative).count() == 1
        assert client.delete(url, {"project_ids": [str(secret.id)]}, format="json").status_code == 204
        assert not InitiativeProject.objects.filter(initiative=initiative).exists()


@pytest.mark.contract
class TestLinkVisibility:
    """Linking is scoped like unlinking: a member outside a project can neither link its work items to a release or
    an initiative, nor link the (private) project to an initiative, nor learn whether the ids exist."""

    def test_release_work_items(self, client, ws_url, workspace, items, stranger):
        release = Release.objects.create(workspace=workspace, name="v1")
        url = ws_url(f"releases/{release.id}/work-items/")
        res = stranger.post(url, {"work_item_ids": [str(items[0].id)]}, format="json")
        assert res.status_code == 400 and str(items[0].id) in res.data["error"]
        assert not ReleaseWorkItem.all_objects.filter(release=release).exists()
        assert client.post(url, {"work_item_ids": [str(items[0].id)]}, format="json").status_code == 201

    def test_initiative_work_items(self, client, ws_url, workspace, items, stranger):
        initiative = Initiative.objects.create(workspace=workspace, name="Grow")
        url = ws_url(f"initiatives/{initiative.id}/work-items/")
        res = stranger.post(url, {"work_item_ids": [str(items[0].id)]}, format="json")
        assert res.status_code == 400 and str(items[0].id) in res.data["error"]
        assert not InitiativeWorkItem.all_objects.filter(initiative=initiative).exists()

    def test_a_private_project_on_an_initiative(self, member_client, ws_url, workspace, create_user):
        secret = make_project(workspace, create_user)
        secret.network = 0
        secret.save(update_fields=["network"])
        initiative = Initiative.objects.create(workspace=workspace, name="Grow")
        res = member_client.post(
            ws_url(f"initiatives/{initiative.id}/projects/"), {"project_ids": [str(secret.id)]}, format="json"
        )
        assert res.status_code == 400 and str(secret.id) in res.data["error"]
        assert not InitiativeProject.all_objects.filter(initiative=initiative).exists()

    def test_a_restricted_guest_cannot_link_at_all(self, make_user, ws_url, workspace, project, items):
        _, guest = make_user(GUEST, workspace=workspace, project=project)
        release = Release.objects.create(workspace=workspace, name="v1")
        res = guest.post(
            ws_url(f"releases/{release.id}/work-items/"), {"work_item_ids": [str(items[0].id)]}, format="json"
        )
        assert res.status_code == 403

    @pytest.mark.parametrize("kind", ["releases", "initiatives"])
    def test_the_link_response_does_not_query_per_work_item(self, kind, client, ws_url, workspace, project, states):
        import re

        from django.db import connection
        from django.test.utils import CaptureQueriesContext

        def state_and_project_reads(n):
            if kind == "releases":
                parent = Release.objects.create(workspace=workspace, name=f"v{n}")
            else:
                parent = Initiative.objects.create(workspace=workspace, name=f"i{n}")
            batch = [make_issue(project, f"Item {n}-{i}", state=states["started"]) for i in range(n)]
            with CaptureQueriesContext(connection) as ctx:
                res = client.post(
                    ws_url(f"{kind}/{parent.id}/work-items/"),
                    {"work_item_ids": [str(issue.id) for issue in batch]},
                    format="json",
                )
            assert res.status_code == 201 and {row["state_group"] for row in res.data} == {"started"}
            # A state or project read of its own (not joined into the work items query).
            return sum(1 for q in ctx.captured_queries if re.search(r'FROM "(states|projects)"', q["sql"]))

        assert state_and_project_reads(1) == state_and_project_reads(5)


@pytest.mark.contract
class TestInitiativeWorkItemQueries:
    def test_a_page_costs_the_same_at_any_size(self, client, ws_url, workspace, project, create_user, sdk):
        from django.db import connection
        from django.test.utils import CaptureQueriesContext

        from plane.db.models import IssueAssignee

        from .test_work_item_support import make_label

        label = make_label(project)

        def page_queries(n):
            initiative = Initiative.objects.create(workspace=workspace, name=f"Grow {n}")
            batch = [make_issue(project, f"Item {n}-{i}", assignees=[create_user], labels=[label]) for i in range(n)]
            link_initiative(initiative, batch)
            with CaptureQueriesContext(connection) as ctx:
                res = client.get(ws_url(f"initiatives/{initiative.id}/work-items/"))
            assert res.status_code == 200 and len(res.data["results"]) == n
            sdk("plane.models.work_items.PaginatedWorkItemResponse", res.data)
            for row in res.data["results"]:
                assert row["assignees"] == [str(create_user.id)] and row["labels"] == [str(label.id)]
            return len(ctx.captured_queries), batch

        one, _ = page_queries(1)
        five, batch = page_queries(5)
        # Not one == five: the first request of a test also warms a per-process cache.
        assert five <= one, (one, five)

        # A removed (soft-deleted) assignee is not listed, as with Plane's own serializer.
        IssueAssignee.objects.filter(issue=batch[0]).delete()
        initiative = Initiative.objects.get(name="Grow 5")
        res = client.get(ws_url(f"initiatives/{initiative.id}/work-items/"))
        row = next(row for row in res.data["results"] if str(row["id"]) == str(batch[0].id))
        assert row["assignees"] == []

    def test_the_link_response_carries_assignees_and_labels(self, client, ws_url, workspace, project, create_user):
        from .test_work_item_support import make_label

        label = make_label(project)
        issue = make_issue(project, "Item", assignees=[create_user], labels=[label])
        initiative = Initiative.objects.create(workspace=workspace, name="Grow")
        res = client.post(
            ws_url(f"initiatives/{initiative.id}/work-items/"), {"work_item_ids": [str(issue.id)]}, format="json"
        )
        assert res.status_code == 201
        assert res.data[0]["assignees"] == [str(create_user.id)] and res.data[0]["labels"] == [str(label.id)]


# ---------------------------------------------------------------- the web app's session routes


def _browser(user, origin="http://testserver") -> APIClient:
    """A real session, as the web app has: login cookie, and the app's own origin on writes."""
    client = APIClient(HTTP_ORIGIN=origin)
    client.force_login(user)
    return client


@pytest.fixture
def app_url(workspace):
    return lambda suffix="": f"/api/workspaces/{workspace.slug}/{suffix}"


@pytest.fixture
def app_project_url(workspace, project):
    return lambda suffix="": f"/api/workspaces/{workspace.slug}/projects/{project.id}/{suffix}"


@pytest.mark.contract
class TestWebAppRoutes:
    def test_every_release_route_on_the_session(self, create_user, app_url, items):
        browser = _browser(create_user)
        label = browser.post(app_url("releases/labels/"), {"name": "Web", "color": "#f00"}, format="json")
        assert label.status_code == 201, label.data
        lid = label.data["id"]
        assert browser.get(app_url("releases/labels/")).data["results"][0]["id"] == lid
        assert browser.patch(app_url(f"releases/labels/{lid}/"), {"name": "Frontend"}, format="json").status_code == 200
        tag = browser.post(app_url("releases/tags/"), {"version": "1.0.0"}, format="json")
        assert tag.status_code == 201
        tid = tag.data["id"]
        assert browser.get(app_url(f"releases/tags/{tid}/")).data["version"] == "1.0.0"
        assert browser.patch(app_url(f"releases/tags/{tid}/"), {"git_tag": "v1"}, format="json").status_code == 200
        assert browser.get(app_url("releases/tags/")).data["total_count"] == 1

        res = browser.post(app_url("releases/"), {"name": "Spring", "tag": tid}, format="json")
        assert res.status_code == 201, res.data
        rid = res.data["id"]
        assert browser.get(app_url("releases/")).data["results"][0]["id"] == rid
        res = browser.patch(app_url(f"releases/{rid}/"), {"status": "released"}, format="json")
        assert res.data["status"] == "released"
        assert browser.post(app_url(f"releases/{rid}/labels/"), {"label_ids": [lid]}, format="json").status_code == 201
        assert browser.get(app_url(f"releases/{rid}/labels/")).data["results"][0]["id"] == lid
        assert (
            browser.delete(app_url(f"releases/{rid}/labels/"), {"label_ids": [lid]}, format="json").status_code == 204
        )
        work = {"work_item_ids": [str(items[0].id)]}
        assert browser.post(app_url(f"releases/{rid}/work-items/"), work, format="json").status_code == 201
        assert browser.get(app_url(f"releases/{rid}/work-items/")).data["total_count"] == 1
        res = browser.get(app_url("releases/"), {"work_item_id": str(items[0].id)})
        assert [row["id"] for row in res.data["results"]] == [rid]
        assert browser.post(app_url(f"releases/{rid}/changelog/generate/"), {"save": True}, format="json").data["saved"]
        assert "Login page" in browser.get(app_url(f"releases/{rid}/changelog/")).data["changelog"]["description_html"]
        res = browser.patch(app_url(f"releases/{rid}/changelog/"), {"description_html": "<p>Hi</p>"}, format="json")
        assert res.status_code == 200
        assert browser.delete(app_url(f"releases/{rid}/work-items/"), work, format="json").status_code == 204
        assert browser.delete(app_url(f"releases/{rid}/")).status_code == 204
        assert browser.delete(app_url(f"releases/labels/{lid}/")).status_code == 204
        assert browser.delete(app_url(f"releases/tags/{tid}/")).status_code == 204
        assert browser.get(app_url(f"releases/{rid}/")).status_code == 404

    def test_every_milestone_and_initiative_route_on_the_session(
        self, create_user, app_url, app_project_url, project, items
    ):
        browser = _browser(create_user)
        res = browser.post(
            app_project_url("milestones/"), {"title": "Beta", "target_date": "2027-01-31"}, format="json"
        )
        assert res.status_code == 201, res.data
        mid = res.data["id"]
        assert browser.get(app_project_url("milestones/")).data["results"][0]["id"] == mid
        assert (
            browser.patch(app_project_url(f"milestones/{mid}/"), {"title": "GA"}, format="json").data["title"] == "GA"
        )
        work = {"issues": [str(items[0].id)]}
        assert browser.post(app_project_url(f"milestones/{mid}/work-items/"), work, format="json").status_code == 201
        assert browser.get(app_project_url(f"milestones/{mid}/")).data["progress"]["completed"] == 1
        assert browser.get(app_project_url(f"milestones/{mid}/work-items/")).data["total_count"] == 1
        assert browser.delete(app_project_url(f"milestones/{mid}/work-items/"), work, format="json").status_code == 204
        assert browser.delete(app_project_url(f"milestones/{mid}/")).status_code == 204

        res = browser.post(app_url("initiatives/"), {"name": "Grow", "state": "PLANNED"}, format="json")
        assert res.status_code == 201, res.data
        iid = res.data["id"]
        assert browser.get(app_url("initiatives/")).data["results"][0]["id"] == iid
        assert browser.get(app_url(f"initiatives/{iid}/")).data["state"] == "PLANNED"
        assert browser.patch(app_url(f"initiatives/{iid}/"), {"state": "ACTIVE"}, format="json").status_code == 200
        projects = {"project_ids": [str(project.id)]}
        assert browser.post(app_url(f"initiatives/{iid}/projects/"), projects, format="json").status_code == 201
        assert browser.get(app_url(f"initiatives/{iid}/projects/")).data["total_count"] == 1
        assert browser.delete(app_url(f"initiatives/{iid}/projects/"), projects, format="json").status_code == 204
        work = {"work_item_ids": [str(items[0].id)]}
        assert browser.post(app_url(f"initiatives/{iid}/work-items/"), work, format="json").status_code == 201
        assert browser.get(app_url(f"initiatives/{iid}/work-items/")).data["total_count"] == 1
        assert browser.delete(app_url(f"initiatives/{iid}/work-items/"), work, format="json").status_code == 204
        assert browser.delete(app_url(f"initiatives/{iid}/")).status_code == 204

    def test_writes_from_another_origin_are_refused(self, create_user, app_url, app_project_url):
        browser = _browser(create_user, origin="https://elsewhere.example")
        assert browser.post(app_url("releases/"), {"name": "Evil"}, format="json").status_code == 403
        assert browser.post(app_url("initiatives/"), {"name": "Evil"}, format="json").status_code == 403
        assert browser.post(app_project_url("milestones/"), {"title": "Evil"}, format="json").status_code == 403
        assert not Release.objects.exists() and not Initiative.objects.exists() and not Milestone.objects.exists()
        # Reads carry no origin check.
        assert browser.get(app_url("releases/")).status_code == 200

    def test_session_and_token_do_not_cross_mounts(self, client, create_user, app_url, ws_url):
        # A personal access token is for /api/v1/ only, and the session for /api/ only.
        assert client.get(app_url("releases/")).status_code in (401, 403)
        assert _browser(create_user).get(ws_url("releases/")).status_code in (401, 403)
        assert APIClient().get(app_url("initiatives/")).status_code in (401, 403)

    def test_workspace_roles_match_the_public_api(self, make_user, create_user, app_url, workspace):
        member, _ = make_user(MEMBER, workspace=workspace)
        guest, _ = make_user(GUEST, workspace=workspace)
        outsider = User.objects.create(email=f"{uuid4().hex[:8]}@x.com", username=uuid4().hex[:12])
        release = Release.objects.create(workspace=workspace, name="Theirs", created_by=create_user)
        initiative = Initiative.objects.create(workspace=workspace, name="Theirs", created_by=create_user)

        member_browser = _browser(member)
        assert member_browser.post(app_url("releases/"), {"name": "Mine"}, format="json").status_code == 201
        assert member_browser.post(app_url("initiatives/"), {"name": "Mine"}, format="json").status_code == 201
        assert member_browser.patch(app_url(f"releases/{release.id}/"), {"name": "X"}, format="json").status_code == 200
        # Deleting takes the creator or an admin.
        assert member_browser.delete(app_url(f"releases/{release.id}/")).status_code == 403
        assert member_browser.delete(app_url(f"initiatives/{initiative.id}/")).status_code == 403
        mine = Release.objects.get(name="Mine")
        assert member_browser.delete(app_url(f"releases/{mine.id}/")).status_code == 204

        guest_browser = _browser(guest)
        for path in ("releases/", "initiatives/", f"releases/{release.id}/", "releases/labels/", "releases/tags/"):
            assert guest_browser.get(app_url(path)).status_code == 200, path
        assert guest_browser.post(app_url("releases/"), {"name": "G"}, format="json").status_code == 403
        assert guest_browser.patch(
            app_url(f"initiatives/{initiative.id}/"), {"name": "G"}, format="json"
        ).status_code == (403)
        assert guest_browser.post(app_url("releases/labels/"), {"name": "G"}, format="json").status_code == 403

        outsider_browser = _browser(outsider)
        assert outsider_browser.get(app_url("releases/")).status_code == 403
        assert outsider_browser.get(app_url(f"initiatives/{initiative.id}/")).status_code == 403

        admin_browser = _browser(create_user)
        assert admin_browser.delete(app_url(f"initiatives/{initiative.id}/")).status_code == 204

    def test_project_roles_for_milestones(self, make_user, create_user, app_project_url, workspace, project):
        member, _ = make_user(MEMBER, workspace=workspace, project=project)
        guest, _ = make_user(GUEST, workspace=workspace, project=project)
        not_in_project, _ = make_user(MEMBER, workspace=workspace)
        milestone = Milestone.objects.create(workspace=workspace, project=project, title="M", created_by=create_user)

        member_browser = _browser(member)
        assert member_browser.post(app_project_url("milestones/"), {"title": "Own"}, format="json").status_code == 201
        assert member_browser.delete(app_project_url(f"milestones/{milestone.id}/")).status_code == 403
        own = Milestone.objects.get(title="Own")
        assert member_browser.delete(app_project_url(f"milestones/{own.id}/")).status_code == 204

        guest_browser = _browser(guest)
        assert guest_browser.get(app_project_url("milestones/")).status_code == 200
        assert guest_browser.post(app_project_url("milestones/"), {"title": "G"}, format="json").status_code == 403

        assert _browser(not_in_project).get(app_project_url("milestones/")).status_code == 403
        assert _browser(create_user).delete(app_project_url(f"milestones/{milestone.id}/")).status_code == 204

    def test_bot_member_uses_the_public_api_like_a_member(self, ws_url, workspace, project, items, create_bot_user):
        WorkspaceMember.objects.create(workspace=workspace, member=create_bot_user, role=MEMBER)
        token = APIToken.objects.create(user=create_bot_user, label="bot", token=f"tok-{uuid4().hex}")
        bot = APIClient()
        bot.credentials(HTTP_X_API_KEY=token.token)
        res = bot.post(ws_url("releases/"), {"name": "From a bot"}, format="json")
        assert res.status_code == 201
        rid = res.data["id"]
        # Not in the project: the work item is not one it can view, so it can neither link nor draft from it.
        work = {"work_item_ids": [str(items[0].id)]}
        assert bot.post(ws_url(f"releases/{rid}/work-items/"), work, format="json").status_code == 400
        ProjectMember.objects.create(project=project, member=create_bot_user, role=MEMBER, is_active=True)
        assert bot.post(ws_url(f"releases/{rid}/work-items/"), work, format="json").status_code == 201
        res = bot.post(ws_url(f"releases/{rid}/changelog/generate/"), {"save": True}, format="json")
        assert res.status_code == 200 and res.data["work_item_count"] == 1
        assert bot.get(ws_url("releases/"), {"work_item_id": str(items[0].id)}).data["results"][0]["id"] == rid

    def test_labels_and_tags_stay_in_their_workspace(self, create_user, app_url, foreign_issue):
        other = foreign_issue.workspace
        label = ReleaseLabel.objects.create(workspace=other, name="Foreign")
        tag = ReleaseTag.objects.create(workspace=other, version="9.9.9")
        browser = _browser(create_user)
        assert browser.get(app_url(f"releases/labels/{label.id}/")).status_code == 404
        assert browser.get(app_url(f"releases/tags/{tag.id}/")).status_code == 404
        res = browser.post(app_url("releases/"), {"name": "R", "tag": str(tag.id)}, format="json")
        assert res.status_code == 400 and "tag" in res.data
