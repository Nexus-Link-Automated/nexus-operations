# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""What the web app's project Pages screen needs from collections: project pages filed in collections (without ever
changing who can see them), the project's page → collection map (`page-collections/`), work item ↔ page links that
show only pages the caller can open, and the session routes under /api/ that mirror /api/v1/."""

from uuid import uuid4

import pytest
from django.utils import timezone
from rest_framework.test import APIClient

from plane.db.models import Page, Project, ProjectMember, ProjectPage, User, WorkspaceMember
from plane.db.models.api import APIToken
from plane.nexus.models import Collection, PageCollection, WorkItemPage

from .conftest import GUEST, MEMBER
from .test_work_item_support import make_issue, make_project

M = "plane.models.collections"


def _browser(user, origin="http://testserver") -> APIClient:
    client = APIClient(HTTP_ORIGIN=origin)
    client.force_login(user)
    return client


@pytest.fixture
def app_url(workspace):
    return lambda suffix="": f"/api/workspaces/{workspace.slug}/{suffix}"


def _collection(api, url, **body):
    res = api.post(url("collections/"), {"name": "Specs", **body}, format="json")
    assert res.status_code == 201, res.data
    return res.data["id"]


def _project_page(api, project_url, **body):
    res = api.post(project_url("pages/"), {"name": "Runbook", "description_html": "<p>x</p>", **body}, format="json")
    assert res.status_code == 201, res.data
    return res.data


def _file(api, url, cid, *page_ids):
    return api.post(url(f"collections/{cid}/pages/"), {"page_ids": list(page_ids)}, format="json")


@pytest.fixture
def people(make_user, workspace, project):
    member = make_user(MEMBER, workspace=workspace, project=project)
    # A workspace member who is only a guest in this project.
    project_guest = make_user(MEMBER, workspace=workspace, project=project, project_role=GUEST)
    # A workspace member outside the project.
    outside = make_user(MEMBER, workspace=workspace)
    return {"member": member, "project_guest": project_guest, "outside": outside}


@pytest.mark.contract
class TestProjectPagesInCollections:
    def test_member_files_moves_and_removes_a_project_page(self, client, people, ws_url, project_url, sdk):
        _, member_api = people["member"]
        cid = _collection(client, ws_url)
        other = _collection(client, ws_url, name="Archive")
        page = _project_page(member_api, project_url)

        res = _file(member_api, ws_url, cid, page["id"])
        assert res.status_code == 201, res.data
        link = sdk(f"{M}.CollectionPage", res.data[0])
        assert link["page"] == page["id"]
        assert member_api.get(project_url(f"pages/{page['id']}/")).data["collection_id"] == cid

        res = member_api.get(ws_url(f"collections/{cid}/pages/"), {"project_id": str(page["projects"][0])})
        assert res.status_code == 200
        listed = sdk(f"{M}.PaginatedCollectionPageResponse", res.data)["results"]
        assert [row["page"]["id"] for row in listed] == [page["id"]]

        res = member_api.patch(ws_url(f"collections/{cid}/pages/{link['id']}/"), {"collection": other}, format="json")
        assert res.status_code == 200 and res.data["collection"] == other
        assert member_api.delete(ws_url(f"collections/{other}/pages/{link['id']}/")).status_code == 204
        assert not PageCollection.objects.filter(page_id=page["id"]).exists()

    def test_project_guest_and_outsider_cannot_file_it(self, client, people, ws_url, project_url):
        cid = _collection(client, ws_url)
        page = _project_page(client, project_url)
        _, guest_api = people["project_guest"]
        _, outside_api = people["outside"]
        # A project guest sees the page (guests may view all features here) but holds no member role.
        Project.objects.filter(pk=page["projects"][0]).update(guest_view_all_features=True)
        res = _file(guest_api, ws_url, cid, page["id"])
        assert res.status_code == 403 and res.data["code"] == "NOT_PROJECT_MEMBER"
        # Outside the project the page does not exist.
        assert _file(outside_api, ws_url, cid, page["id"]).status_code == 404

        link = _file(client, ws_url, cid, page["id"]).data[0]
        for api in (guest_api,):
            res = api.delete(ws_url(f"collections/{cid}/pages/{link['id']}/"))
            assert res.status_code == 403 and res.data["code"] == "NOT_PROJECT_MEMBER"
            res = api.patch(ws_url(f"collections/{cid}/pages/{link['id']}/"), {"sort_order": 1}, format="json")
            assert res.status_code == 403
        assert outside_api.delete(ws_url(f"collections/{cid}/pages/{link['id']}/")).status_code == 404
        assert PageCollection.objects.filter(pk=link["id"]).exists()

    def test_a_private_collection_never_hides_a_project_page(self, client, people, ws_url, project_url):
        cid = _collection(client, ws_url, access=1)
        page = _project_page(client, project_url)
        link = _file(client, ws_url, cid, page["id"]).data[0]
        _, member_api = people["member"]
        # The member is not in the private collection, yet sees the page in the project as before.
        listed = [row["id"] for row in member_api.get(project_url("pages/")).data["results"]]
        assert page["id"] in listed
        assert member_api.get(ws_url(f"collections/{cid}/")).status_code == 404
        # Leaving the private collection keeps the page public, as it was.
        assert client.delete(ws_url(f"collections/{cid}/pages/{link['id']}/")).status_code == 204
        assert Page.objects.get(pk=page["id"]).access == Page.PUBLIC_ACCESS

    def test_deleting_a_collection_archives_project_pages_only_when_asked(self, client, ws_url, project_url):
        private = _collection(client, ws_url, access=1)
        page = _project_page(client, project_url)
        wiki = client.post(ws_url("pages/"), {"name": "W", "description_html": "", "collection_id": private}).data
        _file(client, ws_url, private, page["id"])
        assert client.delete(ws_url(f"collections/{private}/") + "?archive_pages=false").status_code == 204
        assert Page.objects.get(pk=page["id"]).archived_at is None
        assert Page.objects.get(pk=page["id"]).access == Page.PUBLIC_ACCESS
        # A private collection's workspace pages are still archived: unfiled, everyone would see them.
        assert Page.objects.get(pk=wiki["id"]).archived_at is not None

        public = _collection(client, ws_url)
        _file(client, ws_url, public, page["id"])
        assert client.delete(ws_url(f"collections/{public}/")).status_code == 204
        assert Page.objects.get(pk=page["id"]).archived_at is not None

    def test_search_offers_unfiled_project_pages(self, client, ws_url, project_url, project, workspace, create_user):
        cid = _collection(client, ws_url)
        filed, loose = (
            _project_page(client, project_url, name="Filed"),
            _project_page(client, project_url, name="Loose"),
        )
        _file(client, ws_url, cid, filed["id"])
        other_project = make_project(workspace, create_user)
        res = client.get(ws_url(f"collections/{cid}/pages-search/"), {"project_id": str(project.id)})
        assert res.status_code == 200 and [row["id"] for row in res.data] == [loose["id"]]
        assert client.get(ws_url(f"collections/{cid}/pages-search/"), {"project_id": str(other_project.id)}).data == []
        res = client.get(ws_url(f"collections/{cid}/pages-search/"), {"project_id": "not-a-uuid"})
        assert res.status_code == 400
        # Without project_id it is the workspace pages, as before.
        assert client.get(ws_url(f"collections/{cid}/pages-search/")).data == []
        assert client.get(ws_url(f"collections/{cid}/pages/"), {"project_id": "x"}).status_code == 400


@pytest.mark.contract
class TestFilingNeverExposesAProjectPage:
    """Whoever can see a collection sees in it only the project pages they could open in the project itself."""

    @pytest.fixture
    def filed(self, client, ws_url, project_url):
        cid = _collection(client, ws_url)  # public: every workspace member sees it
        public = _project_page(client, project_url, name="Public runbook")
        private = _project_page(client, project_url, name="Admin's private notes", access=1)
        assert _file(client, ws_url, cid, public["id"], private["id"]).status_code == 201
        return cid, public, private

    @staticmethod
    def listed(api, ws_url, cid, **params):
        res = api.get(ws_url(f"collections/{cid}/pages/"), params)
        assert res.status_code == 200, res.data
        return [row["page"]["id"] for row in res.data["results"]]

    def test_outside_the_project_nothing_shows(self, people, ws_url, project_url, project, filed):
        cid, _, _ = filed
        _, outside_api = people["outside"]
        unfiled = _project_page(people["member"][1], project_url, name="Loose")
        assert self.listed(outside_api, ws_url, cid) == []
        assert self.listed(outside_api, ws_url, cid, project_id=str(project.id)) == []
        res = outside_api.get(ws_url(f"collections/{cid}/pages-search/"), {"project_id": str(project.id)})
        assert res.status_code == 200 and unfiled["id"] not in [row["id"] for row in res.data]
        assert outside_api.get(project_url("page-collections/")).status_code == 403

    def test_a_private_page_stays_its_owners(self, client, people, ws_url, project_url, project, filed):
        cid, public, private = filed
        _, member_api = people["member"]
        assert self.listed(member_api, ws_url, cid) == [public["id"]]
        assert set(self.listed(client, ws_url, cid)) == {public["id"], private["id"]}
        loose = _project_page(client, project_url, name="Also private", access=1)
        res = member_api.get(ws_url(f"collections/{cid}/pages-search/"), {"project_id": str(project.id)})
        assert loose["id"] not in [row["id"] for row in res.data]
        # Nor can the member move or unfile it.
        link = PageCollection.objects.get(page_id=private["id"])
        res = member_api.delete(ws_url(f"collections/{cid}/pages/{link.id}/"))
        assert res.status_code == 404

    def test_a_project_guest_sees_what_the_project_shows_them(self, people, ws_url, project, filed):
        cid, public, _ = filed
        guest, guest_api = people["project_guest"]
        assert self.listed(guest_api, ws_url, cid) == []
        Project.objects.filter(pk=project.id).update(guest_view_all_features=True)
        assert self.listed(guest_api, ws_url, cid) == [public["id"]]

    def test_archived_and_deleted_pages_leave_the_listing(self, client, people, ws_url, filed):
        cid, public, private = filed
        _, member_api = people["member"]
        Page.objects.filter(pk=public["id"]).update(archived_at=timezone.now())
        assert self.listed(member_api, ws_url, cid) == []
        Page.objects.filter(pk=public["id"]).update(archived_at=None)
        Page.objects.filter(pk=public["id"]).update(deleted_at=timezone.now())
        assert self.listed(member_api, ws_url, cid) == []
        assert self.listed(client, ws_url, cid) == [private["id"]]

    def test_workspace_guests_have_no_collections(self, guest_client, ws_url, filed):
        cid, _, _ = filed
        assert guest_client.get(ws_url("collections/")).status_code == 403
        assert guest_client.get(ws_url(f"collections/{cid}/pages/")).status_code == 403

    def test_deleting_a_collection_archives_only_what_the_caller_may_archive(self, client, people, ws_url, project_url):
        member, member_api = people["member"]
        _, outside_api = people["outside"]
        theirs = _project_page(member_api, project_url, name="Member's")
        admins = _project_page(client, project_url, name="Admin's")

        # The collection's owner is not in the project: the pages are unfiled, never archived.
        cid = _collection(outside_api, ws_url)
        assert _file(member_api, ws_url, cid, theirs["id"], admins["id"]).status_code == 201
        assert outside_api.delete(ws_url(f"collections/{cid}/")).status_code == 204
        assert not Page.objects.filter(pk__in=[theirs["id"], admins["id"]], archived_at__isnull=False).exists()
        assert not PageCollection.objects.filter(page_id__in=[theirs["id"], admins["id"]]).exists()

        # A project member archives their own page, as in the project, but not the admin's.
        cid = _collection(member_api, ws_url)
        assert _file(member_api, ws_url, cid, theirs["id"], admins["id"]).status_code == 201
        assert member_api.delete(ws_url(f"collections/{cid}/")).status_code == 204
        assert Page.objects.get(pk=theirs["id"]).archived_at is not None
        assert Page.objects.get(pk=admins["id"]).archived_at is None


@pytest.mark.contract
class TestProjectPageCollectionMap:
    def test_lists_the_visible_filings(self, client, people, ws_url, project_url, sdk):
        _, member_api = people["member"]
        public = _collection(client, ws_url)
        private = _collection(client, ws_url, access=1)
        a, b = _project_page(client, project_url, name="A"), _project_page(client, project_url, name="B")
        hidden_page = _project_page(client, project_url, name="Mine", access=1)
        _file(client, ws_url, public, a["id"], hidden_page["id"])
        _file(client, ws_url, private, b["id"])

        res = client.get(project_url("page-collections/"))
        assert res.status_code == 200
        rows = [sdk(f"{M}.CollectionPage", row) for row in res.data]
        assert {(row["page"], row["collection"]) for row in rows} == {
            (a["id"], public),
            (hidden_page["id"], public),
            (b["id"], private),
        }
        # The member sees neither the private collection nor the admin's private page.
        assert [(row["page"], row["collection"]) for row in member_api.get(project_url("page-collections/")).data] == [
            (a["id"], public)
        ]

    def test_roles(self, client, people, project_url, guest_client, outsider_client):
        _, guest_api = people["project_guest"]
        _, outside_api = people["outside"]
        assert guest_api.get(project_url("page-collections/")).status_code == 200
        # Workspace guests have no collections; outsiders and non-members no project.
        assert guest_client.get(project_url("page-collections/")).status_code == 403
        assert outside_api.get(project_url("page-collections/")).status_code == 403
        assert outsider_client.get(project_url("page-collections/")).status_code == 403


@pytest.mark.contract
class TestWorkItemPageLinks:
    def test_a_link_to_a_page_hidden_in_a_private_collection_is_not_listed(
        self, client, people, ws_url, project_url, project
    ):
        _, member_api = people["member"]
        issue = make_issue(project)
        private = _collection(client, ws_url, access=1)
        wiki = client.post(ws_url("pages/"), {"name": "Secret plan", "description_html": "", "collection_id": private})
        visible = _project_page(client, project_url)
        url = project_url(f"work-items/{issue.id}/pages/")
        assert client.post(url, {"page_id": wiki.data["id"]}, format="json").status_code == 201
        assert client.post(url, {"page_id": visible["id"]}, format="json").status_code == 201
        assert len(client.get(url).data["results"]) == 2
        listed = [row["page"]["id"] for row in member_api.get(url).data["results"]]
        assert listed == [visible["id"]]

    def test_project_guest_sees_project_page_links_only(self, client, people, ws_url, project_url, project):
        issue = make_issue(project)
        project.guest_view_all_features = True
        project.save()
        wiki = client.post(ws_url("pages/"), {"name": "Wiki", "description_html": ""}, format="json").data
        page = _project_page(client, project_url)
        url = project_url(f"work-items/{issue.id}/pages/")
        client.post(url, {"page_id": wiki["id"]}, format="json")
        client.post(url, {"page_id": page["id"]}, format="json")
        guest, guest_api = people["project_guest"]
        # A workspace member who is a project guest sees both pages.
        assert {row["page"]["id"] for row in guest_api.get(url).data["results"]} == {wiki["id"], page["id"]}
        # A workspace guest never sees the wiki, so its link is left out.
        WorkspaceMember.objects.filter(member=guest).update(role=GUEST)
        res = guest_api.get(url)
        assert res.status_code == 200 and [row["page"]["id"] for row in res.data["results"]] == [page["id"]]


@pytest.mark.contract
class TestCollectionSessionRoutes:
    def test_every_route_on_the_session(self, create_user, workspace, project, app_url, make_user):
        browser = _browser(create_user)
        teammate, _ = make_user(MEMBER, workspace=workspace, project=project)
        page = Page.objects.create(workspace=workspace, name="Runbook", owned_by=create_user)
        ProjectPage.objects.create(workspace=workspace, project=project, page=page)
        page_id = str(page.id)

        res = browser.post(app_url("collections/"), {"name": "Specs", "access": 1}, format="json")
        assert res.status_code == 201, res.data
        cid = res.data["id"]
        assert [row["id"] for row in browser.get(app_url("collections/")).data] == [cid]
        assert browser.patch(app_url(f"collections/{cid}/"), {"name": "Docs"}, format="json").data["name"] == "Docs"
        assert browser.get(app_url(f"collections/{cid}/")).data["access"] == 1

        res = browser.post(
            app_url(f"collections/{cid}/members/"), {"member": str(teammate.id), "access": 0}, format="json"
        )
        assert res.status_code == 201, res.data
        member_row = res.data["id"]
        assert len(browser.get(app_url(f"collections/{cid}/members/")).data) == 2
        res = browser.patch(app_url(f"collections/{cid}/members/{member_row}/"), {"access": 2}, format="json")
        assert res.status_code == 200 and res.data["access"] == 2

        res = browser.get(app_url(f"collections/{cid}/pages-search/"), {"project_id": str(project.id)})
        assert [row["id"] for row in res.data] == [page_id]
        res = browser.post(app_url(f"collections/{cid}/pages/"), {"page_ids": [page_id]}, format="json")
        assert res.status_code == 201, res.data
        link_id = res.data[0]["id"]
        assert browser.get(app_url(f"projects/{project.id}/page-collections/")).data[0]["id"] == link_id
        assert browser.get(app_url(f"collections/{cid}/pages/")).data["results"][0]["page"]["id"] == page_id
        res = browser.patch(app_url(f"collections/{cid}/pages/{link_id}/"), {"sort_order": 3}, format="json")
        assert res.status_code == 200
        assert browser.delete(app_url(f"collections/{cid}/pages/{link_id}/")).status_code == 204

        issue = make_issue(project)
        url = app_url(f"projects/{project.id}/work-items/{issue.id}/pages/")
        res = browser.post(url, {"page_id": page_id}, format="json")
        assert res.status_code == 201, res.data
        assert browser.get(url).data["results"][0]["page"]["name"] == "Runbook"
        assert browser.delete(f"{url}{res.data['id']}/").status_code == 204
        assert not WorkItemPage.objects.filter(issue=issue).exists()

        assert browser.delete(app_url(f"collections/{cid}/members/{member_row}/")).status_code == 204
        assert browser.delete(app_url(f"collections/{cid}/") + "?archive_pages=false").status_code == 204
        assert not Collection.objects.filter(pk=cid).exists()

    def test_writes_from_another_origin_are_refused(self, create_user, app_url):
        browser = _browser(create_user, origin="https://elsewhere.example")
        assert browser.post(app_url("collections/"), {"name": "Evil"}, format="json").status_code == 403
        assert not Collection.objects.exists()
        assert browser.get(app_url("collections/")).status_code == 200

    def test_session_and_token_do_not_cross_mounts(self, client, create_user, app_url, ws_url):
        assert client.get(app_url("collections/")).status_code in (401, 403)
        assert _browser(create_user).get(ws_url("collections/")).status_code in (401, 403)
        assert APIClient().get(app_url("collections/")).status_code in (401, 403)

    def test_roles_match_the_public_api(self, make_user, app_url, workspace, project):
        guest, _ = make_user(GUEST, workspace=workspace, project=project)
        outsider = User.objects.create(email=f"{uuid4().hex[:8]}@x.com", username=uuid4().hex[:12])
        member, _ = make_user(MEMBER, workspace=workspace)
        assert _browser(member).post(app_url("collections/"), {"name": "Mine"}, format="json").status_code == 201
        for user in (guest, outsider):
            assert _browser(user).get(app_url("collections/")).status_code == 403
            assert _browser(user).post(app_url("collections/"), {"name": "X"}, format="json").status_code == 403
        issue = make_issue(project, creator=guest)
        url = app_url(f"projects/{project.id}/work-items/{issue.id}/pages/")
        assert _browser(guest).get(url).status_code == 200
        assert _browser(guest).post(url, {"page_id": str(uuid4())}, format="json").status_code == 403
        assert _browser(outsider).get(url).status_code == 403

    def test_bot_member_files_project_pages_with_a_token(
        self, workspace, project, ws_url, project_url, create_bot_user
    ):
        WorkspaceMember.objects.create(workspace=workspace, member=create_bot_user, role=MEMBER)
        ProjectMember.objects.create(project=project, member=create_bot_user, role=MEMBER, is_active=True)
        token = APIToken.objects.create(user=create_bot_user, label="bot", token=f"tok-{uuid4().hex}")
        bot = APIClient()
        bot.credentials(HTTP_X_API_KEY=token.token)
        cid = _collection(bot, ws_url)
        page = _project_page(bot, project_url, collection_id=cid)
        assert page["collection_id"] == cid
        assert [row["page"] for row in bot.get(project_url("page-collections/")).data] == [page["id"]]
