# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""What the web app's work item type, custom property, template and relation screens need.

Every property value of a work item in one read; the relation definition behind each related work item; the
work item type on the web app's own work item routes; and the session routes under /api/ that mirror /api/v1/.
"""

from contextlib import contextmanager
from unittest import mock
from uuid import uuid4

import pytest
from django.db import connection
from django.test.utils import CaptureQueriesContext
from rest_framework.test import APIClient

from plane.db.models import (
    DraftIssue,
    Issue,
    IssueLabel,
    IssueRelation,
    IssueType,
    Label,
    ProjectMember,
    User,
    Workspace,
    WorkspaceMember,
)
from plane.db.models.issue_type import ProjectIssueType
from plane.nexus.models import (
    WorkItemCustomRelation,
    WorkItemProperty,
    WorkItemPropertyOption,
    WorkItemPropertyValue,
    WorkItemRelationDefinition,
    WorkItemTemplate,
    WorkItemTypeProperty,
)
from plane.nexus.views.work_item import BUILTIN_RELATION_DEFINITIONS

from .conftest import ADMIN, GUEST, MEMBER

VALUE = "plane.models.work_item_properties.WorkItemPropertyValueDetail"
ITEM = "plane.models.work_items.WorkItemWithRelationType"


@pytest.fixture
def bug(workspace, project):
    issue_type = IssueType.objects.create(workspace=workspace, name="Bug")
    ProjectIssueType.objects.create(issue_type=issue_type, project=project)
    return issue_type


def _prop(workspace, display_name, property_type, issue_type=None, **extra):
    prop = WorkItemProperty.objects.create(
        workspace=workspace, display_name=display_name, property_type=property_type, **extra
    )
    if issue_type is not None:
        WorkItemTypeProperty.objects.create(workspace=workspace, issue_type=issue_type, property=prop)
    return prop


@pytest.fixture
def issue(workspace, project, create_user):
    issue = Issue(name="Crash", project=project, workspace=workspace)
    issue.save(created_by_id=create_user.id)
    return issue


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


@contextmanager
def _quiet_issue_tasks():
    """The web app's work item routes queue activity tasks; they are not what these tests check."""
    with (
        mock.patch("plane.app.views.issue.base.issue_activity"),
        mock.patch("plane.app.views.issue.base.model_activity"),
        mock.patch("plane.app.views.issue.base.issue_description_version_task"),
    ):
        yield


# --------------------------------------------------------------------------- every value of a work item


@pytest.mark.contract
class TestAllPropertyValues:
    def test_lists_every_value_in_property_order(self, client, project_url, workspace, bug, issue, sdk):
        notes = _prop(workspace, "Notes", "TEXT", bug, sort_order=2)
        tags = _prop(workspace, "Tags", "OPTION", bug, is_multi=True, sort_order=1)
        a = WorkItemPropertyOption.objects.create(workspace=workspace, property=tags, name="A")
        b = WorkItemPropertyOption.objects.create(workspace=workspace, property=tags, name="B")
        assert client.post(
            project_url(f"work-items/{issue.id}/work-item-properties/{notes.id}/values/"),
            {"value": "hi"},
            format="json",
        ).status_code in (200, 201)
        assert client.post(
            project_url(f"work-items/{issue.id}/work-item-properties/{tags.id}/values/"),
            {"value": [str(a.id), str(b.id)]},
            format="json",
        ).status_code in (200, 201)

        res = client.get(project_url(f"work-items/{issue.id}/work-item-property-values/"))

        assert res.status_code == 200, res.data
        for row in res.data:
            sdk(VALUE, row)
        assert [(row["property_id"], row["value"]) for row in res.data] == [
            (str(tags.id), str(a.id)),
            (str(tags.id), str(b.id)),
            (str(notes.id), "hi"),
        ]

    def test_empty_and_other_work_items(self, client, project_url, workspace, project, bug, issue):
        notes = _prop(workspace, "Notes", "TEXT", bug)
        other = Issue.objects.create(name="Other", project=project, workspace=workspace)
        WorkItemPropertyValue.objects.create(
            workspace=workspace, project=project, issue=other, property=notes, value_text="x"
        )
        assert client.get(project_url(f"work-items/{issue.id}/work-item-property-values/")).data == []

    def test_scope(self, client, project_url, project, outsider_client, member_client, guest_client, issue):
        # A guest sees every work item where the project lets guests see everything.
        project.guest_view_all_features = True
        project.save()
        url = project_url(f"work-items/{issue.id}/work-item-property-values/")
        assert member_client.get(url).status_code == 200
        assert guest_client.get(url).status_code == 200
        assert outsider_client.get(url).status_code == 403
        assert client.get(project_url(f"work-items/{uuid4()}/work-item-property-values/")).status_code == 404
        # Read only.
        assert client.post(url, {}, format="json").status_code == 405

    def test_restricted_guest_sees_only_their_own_work_items(
        self, make_user, project, project_url, workspace, bug, issue
    ):
        project.guest_view_all_features = False
        project.save()
        notes = _prop(workspace, "Notes", "TEXT", bug)
        WorkItemPropertyValue.objects.create(
            workspace=workspace, project=project, issue=issue, property=notes, value_text="secret"
        )
        guest, guest_client = make_user(GUEST, workspace=workspace, project=project)
        assert guest_client.get(project_url(f"work-items/{issue.id}/work-item-property-values/")).status_code == 404
        # The single-property route hid nothing before: it is held to the same rule.
        one = project_url(f"work-items/{issue.id}/work-item-properties/{notes.id}/values/")
        assert guest_client.get(one).status_code == 404
        own = Issue(name="Mine", project=project, workspace=workspace)
        own.save(created_by_id=guest.id)
        assert guest_client.get(project_url(f"work-items/{own.id}/work-item-property-values/")).status_code == 200


# --------------------------------------------------------------------------- relation definition ids


@pytest.mark.contract
class TestRelationDefinitionIds:
    def test_each_related_work_item_names_its_definition(self, client, project_url, workspace, project, issue, sdk):
        blocks = WorkItemRelationDefinition.objects.create(
            workspace=workspace, name="Implements", outward="implements", inward="implemented by"
        )
        spec = Issue.objects.create(name="Spec", project=project, workspace=workspace)
        dup = Issue.objects.create(name="Dup", project=project, workspace=workspace)
        WorkItemCustomRelation.objects.create(definition=blocks, issue=issue, related_issue=spec, project=project)
        IssueRelation.objects.create(
            issue=issue, related_issue=dup, relation_type="duplicate", project=project, workspace=workspace
        )

        res = client.get(project_url(f"work-items/{issue.id}/work-item-relations/"))
        assert res.status_code == 200, res.data
        for item in (*res.data["implements"], *res.data["duplicate"]):
            sdk(ITEM, item)
        assert [(r["id"], r["relation_definition_id"]) for r in res.data["implements"]] == [
            (str(spec.id), str(blocks.id))
        ]
        assert res.data["duplicate"][0]["relation_definition_id"] == BUILTIN_RELATION_DEFINITIONS["duplicate"]["id"]
        # Seen from the other side, the same definition under its inward label.
        res = client.get(project_url(f"work-items/{spec.id}/work-item-relations/"))
        assert res.data["implemented by"][0]["relation_definition_id"] == str(blocks.id)

        # The id removes exactly that relation, even when the pair has another one.
        IssueRelation.objects.create(
            issue=issue, related_issue=spec, relation_type="relates_to", project=project, workspace=workspace
        )
        url = project_url(f"work-items/{issue.id}/work-item-relations/{spec.id}/")
        assert client.delete(url).status_code == 409
        assert client.delete(f"{url}?relation_definition_id={blocks.id}").status_code == 204
        assert not WorkItemCustomRelation.objects.filter(definition=blocks).exists()
        assert IssueRelation.objects.filter(issue=issue, related_issue=spec).exists()

    def test_query_count_does_not_grow_with_the_related_work_items(
        self, client, project_url, workspace, project, issue
    ):
        implements = WorkItemRelationDefinition.objects.create(
            workspace=workspace, name="Implements", outward="implements", inward="implemented by"
        )
        label = Label.objects.create(name="L", project=project, workspace=workspace)
        url = project_url(f"work-items/{issue.id}/work-item-relations/")

        def relate(n):
            for i in range(n):
                other = Issue.objects.create(name=f"R{i}", project=project, workspace=workspace)
                IssueLabel.objects.create(issue=other, label=label, project=project, workspace=workspace)
                WorkItemCustomRelation.objects.create(
                    definition=implements, issue=issue, related_issue=other, project=project
                )
                IssueRelation.objects.create(
                    issue=issue, related_issue=other, relation_type="relates_to", project=project, workspace=workspace
                )

        relate(1)
        with CaptureQueriesContext(connection) as one:
            assert client.get(url).status_code == 200
        relate(5)
        with CaptureQueriesContext(connection) as six:
            res = client.get(url)
        assert res.status_code == 200
        assert len(res.data["implements"]) == 6 and len(res.data["relates_to"]) == 6
        assert all(item["label_ids"] == [str(label.id)] for item in res.data["implements"])
        # Each related work item was two queries (its labels and assignees) per relation before. (The first
        # request may also touch the API token, hence at most.)
        assert len(six.captured_queries) <= len(one.captured_queries)


# --------------------------------------------------------------------------- type on the web app's work item routes


@pytest.mark.contract
class TestWorkItemTypeOnSessionRoutes:
    def test_create_with_a_type_of_the_project(self, create_user, app_project_url, bug):
        browser = _browser(create_user)
        with _quiet_issue_tasks():
            res = browser.post(app_project_url("issues/"), {"name": "Typed", "type_id": str(bug.id)}, format="json")
        assert res.status_code == 201, res.data
        assert res.data["type_id"] == bug.id
        issue = Issue.objects.get(pk=res.data["id"])
        assert issue.type_id == bug.id
        detail = browser.get(app_project_url(f"issues/{issue.id}/"))
        assert detail.status_code == 200
        assert str(detail.data["type_id"]) == str(bug.id)

    def test_change_and_clear_the_type(self, create_user, app_project_url, workspace, project, bug, issue):
        story = IssueType.objects.create(workspace=workspace, name="Story")
        ProjectIssueType.objects.create(issue_type=story, project=project)
        browser = _browser(create_user)
        url = app_project_url(f"issues/{issue.id}/")
        with _quiet_issue_tasks():
            assert browser.patch(url, {"type_id": str(story.id)}, format="json").status_code == 204
            issue.refresh_from_db()
            assert issue.type_id == story.id
            assert browser.patch(url, {"type_id": None}, format="json").status_code == 204
        issue.refresh_from_db()
        assert issue.type_id is None

    @pytest.mark.parametrize("key", ["type_id", "type"])
    def test_types_outside_the_project_are_refused(self, create_user, app_project_url, workspace, issue, key):
        # A workspace type not imported into the project, and another workspace's type.
        unlinked = IssueType.objects.create(workspace=workspace, name="Unlinked")
        owner = User.objects.create(email=f"{uuid4().hex[:8]}@x.com", username=uuid4().hex[:12])
        other_ws = Workspace.objects.create(name="Else", slug=f"else-{uuid4().hex[:6]}", owner=owner)
        foreign = IssueType.objects.create(workspace=other_ws, name="Foreign")
        browser = _browser(create_user)
        for issue_type in (unlinked, foreign):
            with _quiet_issue_tasks():
                res = browser.post(app_project_url("issues/"), {"name": "X", key: str(issue_type.id)}, format="json")
                assert res.status_code == 400, res.data
                res = browser.patch(app_project_url(f"issues/{issue.id}/"), {key: str(issue_type.id)}, format="json")
                assert res.status_code == 400, res.data
        issue.refresh_from_db()
        assert issue.type_id is None
        assert not Issue.objects.filter(name="X").exists()

    def test_drafts_take_only_a_type_of_their_project(self, create_user, app_url, workspace, project, bug):
        unlinked = IssueType.objects.create(workspace=workspace, name="Unlinked")
        owner = User.objects.create(email=f"{uuid4().hex[:8]}@x.com", username=uuid4().hex[:12])
        other_ws = Workspace.objects.create(name="Else", slug=f"else-{uuid4().hex[:6]}", owner=owner)
        foreign = IssueType.objects.create(workspace=other_ws, name="Foreign")
        browser = _browser(create_user)
        url = app_url("draft-issues/")
        with mock.patch("plane.app.views.workspace.draft.issue_activity"):
            for issue_type in (unlinked, foreign):
                res = browser.post(
                    url, {"name": "D", "project_id": str(project.id), "type": str(issue_type.id)}, format="json"
                )
                assert res.status_code == 400, res.data
            # Without a project there is no type to check against.
            assert browser.post(url, {"name": "D", "type": str(bug.id)}, format="json").status_code == 400
            assert not DraftIssue.objects.filter(name="D").exists()
            res = browser.post(url, {"name": "D", "project_id": str(project.id), "type": str(bug.id)}, format="json")
            assert res.status_code == 201, res.data
            draft = DraftIssue.objects.get(name="D")
            assert draft.type_id == bug.id
            res = browser.patch(app_url(f"draft-issues/{draft.id}/"), {"type": str(foreign.id)}, format="json")
            assert res.status_code == 400, res.data
        draft.refresh_from_db()
        assert draft.type_id == bug.id

    def test_list_carries_the_type(self, create_user, app_project_url, bug, issue):
        issue.type = bug
        issue.save()
        res = _browser(create_user).get(app_project_url("issues/list/"), {"issues": str(issue.id)})
        assert res.status_code == 200, res.data
        assert str(res.data[0]["type_id"]) == str(bug.id)


# --------------------------------------------------------------------------- session routes


@pytest.mark.contract
class TestWebAppRoutes:
    def test_every_route_the_screens_use(self, create_user, app_url, app_project_url, workspace, project, issue):
        browser = _browser(create_user)

        # Types: created at the workspace straight into the project, edited, imported, listed per project.
        res = browser.post(
            app_url("work-item-types/"), {"name": "Bug", "project_ids": [str(project.id)]}, format="json"
        )
        assert res.status_code == 201, res.data
        bug_id = res.data["id"]
        assert res.data["project_ids"] == [str(project.id)]
        res = browser.patch(app_url(f"work-item-types/{bug_id}/"), {"description": "Defects"}, format="json")
        assert res.status_code == 200 and res.data["description"] == "Defects"
        res = browser.post(app_url("work-item-types/"), {"name": "Story"}, format="json")
        story_id = res.data["id"]
        res = browser.post(app_project_url("import-work-item-types/"), {"work_item_types": [story_id]}, format="json")
        assert res.status_code == 200, res.data
        assert {t["id"] for t in browser.get(app_project_url("work-item-types/")).data} == {bug_id, story_id}
        assert browser.get(app_project_url("features/")).data["work_item_types"] is True
        res = browser.patch(app_project_url("features/"), {"work_item_types": False}, format="json")
        assert res.status_code == 200 and res.data["work_item_types"] is False
        assert browser.patch(app_project_url("features/"), {"work_item_types": True}, format="json").status_code == 200

        # Properties, options, attached to a type, then read through the project.
        res = browser.post(
            app_url("work-item-properties/"),
            {"display_name": "Severity", "property_type": "OPTION", "is_required": True, "options": [{"name": "Low"}]},
            format="json",
        )
        assert res.status_code == 201, res.data
        severity_id, low_id = res.data["id"], res.data["options"][0]["id"]
        res = browser.post(app_url(f"work-item-properties/{severity_id}/options/"), {"name": "High"}, format="json")
        assert res.status_code == 201
        high_id = res.data["id"]
        res = browser.patch(
            app_url(f"work-item-properties/{severity_id}/options/{high_id}/"), {"sort_order": 1}, format="json"
        )
        assert res.status_code == 200
        res = browser.patch(app_url(f"work-item-properties/{severity_id}/"), {"description": "How bad"}, format="json")
        assert res.status_code == 200
        res = browser.post(
            app_url(f"work-item-types/{bug_id}/properties/"), {"properties": [severity_id]}, format="json"
        )
        assert res.status_code == 200, res.data
        assert browser.get(app_url(f"work-item-types/{bug_id}/properties/")).data == [severity_id]
        res = browser.get(app_project_url(f"work-item-types/{bug_id}/work-item-properties/"))
        assert [p["id"] for p in res.data] == [severity_id]
        assert [p["id"] for p in browser.get(app_project_url("work-item-properties/")).data] == [severity_id]
        assert len(browser.get(app_url("work-item-properties/")).data) == 1

        # A value on the work item.
        values = f"work-items/{issue.id}/work-item-properties/{severity_id}/values/"
        res = browser.post(app_project_url(values), {"value": high_id}, format="json")
        assert res.status_code in (200, 201), res.data
        res = browser.get(app_project_url(f"work-items/{issue.id}/work-item-property-values/"))
        assert [row["value"] for row in res.data] == [high_id]
        assert browser.delete(app_project_url(values)).status_code == 204
        assert browser.delete(app_url(f"work-item-properties/{severity_id}/options/{low_id}/")).status_code == 204

        # Templates, at the workspace and in the project.
        data = {"name": "Crash report", "priority": "high", "type_id": bug_id}
        res = browser.post(
            app_project_url("workitems/templates/"), {"name": "Bug report", "template_data": data}, format="json"
        )
        assert res.status_code == 201, res.data
        tid = res.data["id"]
        res = browser.patch(
            app_project_url(f"workitems/templates/{tid}/"), {"template_data": {"label_ids": []}}, format="json"
        )
        assert res.data["template_data"] == {**data, "label_ids": []}
        res = browser.post(app_url("workitems/templates/"), {"name": "Any project"}, format="json")
        assert res.status_code == 201
        wid = res.data["id"]
        names = {t["name"] for t in browser.get(app_url("workitems/templates/")).data}
        assert names == {"Bug report", "Any project"}
        assert (
            browser.patch(app_url(f"workitems/templates/{wid}/"), {"name": "Renamed"}, format="json").status_code == 200
        )
        assert browser.delete(app_url(f"workitems/templates/{wid}/")).status_code == 204
        assert browser.delete(app_project_url(f"workitems/templates/{tid}/")).status_code == 204

        # Relation definitions, and a relation of one.
        res = browser.post(
            app_url("work-item-relation-definitions/"),
            {"name": "Implements", "outward": "implements", "inward": "implemented by"},
            format="json",
        )
        assert res.status_code == 201, res.data
        did = res.data["id"]
        listed = browser.get(app_url("work-item-relation-definitions/")).data["results"]
        assert [d["id"] for d in listed][-1] == did
        res = browser.patch(app_url(f"work-item-relation-definitions/{did}/"), {"color": "#ff0000"}, format="json")
        assert res.status_code == 200
        spec = Issue.objects.create(name="Spec", project=project, workspace=workspace)
        res = browser.post(
            app_project_url(f"work-items/{issue.id}/work-item-relations/"),
            {"relation_definition_id": did, "relation_definition_type": "implements", "work_item_ids": [str(spec.id)]},
            format="json",
        )
        assert res.status_code == 201, res.data
        res = browser.get(app_project_url(f"work-items/{issue.id}/work-item-relations/"))
        assert res.data["implements"][0]["relation_definition_id"] == did
        res = browser.delete(
            app_project_url(f"work-items/{issue.id}/work-item-relations/{spec.id}/?relation_definition_id={did}")
        )
        assert res.status_code == 204
        assert browser.delete(app_url(f"work-item-relation-definitions/{did}/")).status_code == 204

        # Removing and deleting types.
        assert browser.delete(app_url(f"work-item-types/{bug_id}/properties/{severity_id}/")).status_code == 204
        assert browser.delete(app_url(f"work-item-properties/{severity_id}/")).status_code == 204
        assert browser.delete(app_project_url(f"work-item-types/{story_id}/")).status_code == 204
        assert browser.delete(app_url(f"work-item-types/{story_id}/")).status_code == 204
        assert browser.get(app_url(f"work-item-types/{story_id}/")).status_code == 404

    def test_api_only_routes_are_not_mounted(self, create_user, app_url, app_project_url, bug):
        browser = _browser(create_user)
        assert browser.get(app_url("pages/templates/")).status_code == 404
        assert browser.get(app_url("projects/templates/")).status_code == 404
        # Mounted for the screens' reads; a write still answers that the workspace owns properties.
        res = browser.post(app_project_url("work-item-properties/"), {}, format="json")
        assert res.status_code == 400 and res.data["code"] == "workspace_managed"

    def test_writes_from_another_origin_are_refused(self, create_user, app_url):
        browser = _browser(create_user, origin="https://elsewhere.example")
        assert browser.post(app_url("work-item-types/"), {"name": "Evil"}, format="json").status_code == 403
        assert not IssueType.objects.filter(name="Evil").exists()
        assert browser.get(app_url("work-item-types/")).status_code == 200

    def test_session_and_token_do_not_cross_mounts(self, client, create_user, app_url, ws_url):
        assert client.get(app_url("work-item-types/")).status_code in (401, 403)
        assert _browser(create_user).get(ws_url("work-item-types/")).status_code in (401, 403)
        assert APIClient().get(app_url("work-item-types/")).status_code in (401, 403)

    def test_roles_match_the_public_api(self, make_user, app_url, app_project_url, workspace, project, bug, issue):
        project.guest_view_all_features = True
        project.save()
        severity = _prop(workspace, "Severity", "TEXT", bug)
        template = WorkItemTemplate.objects.create(workspace=workspace, project=project, name="T")
        member, _ = make_user(MEMBER, workspace=workspace, project=project)
        guest, _ = make_user(GUEST, workspace=workspace, project=project)
        ws_only, _ = make_user(MEMBER, workspace=workspace)
        outsider = User.objects.create(email=f"{uuid4().hex[:8]}@x.com", username=uuid4().hex[:12])
        value_url = app_project_url(f"work-items/{issue.id}/work-item-properties/{severity.id}/values/")
        all_values = app_project_url(f"work-items/{issue.id}/work-item-property-values/")
        relations = app_project_url(f"work-items/{issue.id}/work-item-relations/")
        catalogue_writes = [
            ("post", app_url("work-item-types/"), {"name": "Nope"}),
            ("patch", app_url(f"work-item-types/{bug.id}/"), {"name": "Nope"}),
            ("post", app_url("work-item-properties/"), {"display_name": "Nope", "property_type": "TEXT"}),
            ("post", app_url(f"work-item-types/{bug.id}/properties/"), {"properties": [str(severity.id)]}),
            ("post", app_url("work-item-relation-definitions/"), {"name": "Nope"}),
            ("post", app_url("workitems/templates/"), {"name": "Nope"}),
        ]
        project_admin_writes = [
            ("post", app_project_url("import-work-item-types/"), {"work_item_types": [str(bug.id)]}),
            ("delete", app_project_url(f"work-item-types/{bug.id}/"), None),
            ("post", app_project_url("workitems/templates/"), {"name": "Nope"}),
            ("patch", app_project_url(f"workitems/templates/{template.id}/"), {"name": "Nope"}),
            ("patch", app_project_url("features/"), {"work_item_types": False}),
        ]

        def call(browser, method, url, body):
            return getattr(browser, method)(url, body, format="json") if body is not None else browser.delete(url)

        # A project member reads everything, writes values and relations, and nothing else.
        browser = _browser(member)
        for url in (app_url("work-item-types/"), app_project_url("work-item-types/"), all_values, relations):
            assert browser.get(url).status_code == 200, url
        assert browser.post(value_url, {"value": "S1"}, format="json").status_code in (200, 201)
        for method, url, body in catalogue_writes + project_admin_writes:
            assert call(browser, method, url, body).status_code == 403, (method, url)

        # A project guest reads, and writes nothing.
        browser = _browser(guest)
        assert browser.get(all_values).status_code == 200
        assert browser.get(app_project_url("workitems/templates/")).status_code == 200
        assert browser.post(value_url, {"value": "S2"}, format="json").status_code == 403
        assert browser.post(relations, {"relation_definition_type": "relates_to"}, format="json").status_code == 403

        # A workspace member outside the project sees the catalogue only.
        browser = _browser(ws_only)
        assert browser.get(app_url("work-item-types/")).status_code == 200
        assert browser.get(app_project_url("work-item-types/")).status_code == 403
        assert browser.get(all_values).status_code == 403

        # Not in the workspace: nothing.
        browser = _browser(outsider)
        assert browser.get(app_url("work-item-types/")).status_code == 403
        assert browser.get(all_values).status_code == 403

        assert WorkItemPropertyValue.objects.get(issue=issue, property=severity).value_text == "S1"
        assert not IssueType.objects.filter(name="Nope").exists()
        assert ProjectIssueType.objects.filter(issue_type=bug, project=project).exists()

    def test_a_project_admin_who_is_a_workspace_member_manages_the_project_only(
        self, app_url, app_project_url, workspace, project, bug
    ):
        lead = User.objects.create(email=f"{uuid4().hex[:8]}@x.com", username=uuid4().hex[:12])
        WorkspaceMember.objects.create(workspace=workspace, member=lead, role=MEMBER)
        ProjectMember.objects.create(project=project, member=lead, role=ADMIN, is_active=True)
        story = IssueType.objects.create(workspace=workspace, name="Story")
        browser = _browser(lead)
        res = browser.post(
            app_project_url("import-work-item-types/"), {"work_item_types": [str(story.id)]}, format="json"
        )
        assert res.status_code == 200, res.data
        assert browser.post(app_project_url("workitems/templates/"), {"name": "Mine"}, format="json").status_code == 201
        assert browser.patch(app_project_url("features/"), {"work_item_types": True}, format="json").status_code == 200
        # The catalogue stays the workspace admins'.
        assert browser.post(app_url("work-item-types/"), {"name": "Epic"}, format="json").status_code == 403
        assert browser.patch(app_url(f"work-item-types/{story.id}/"), {"name": "X"}, format="json").status_code == 403

    def test_bot_member_writes_values_with_its_token(
        self, create_bot_user, project_url, ws_url, workspace, project, bug, issue
    ):
        from plane.db.models.api import APIToken

        WorkspaceMember.objects.create(workspace=workspace, member=create_bot_user, role=MEMBER)
        ProjectMember.objects.create(project=project, member=create_bot_user, role=MEMBER, is_active=True)
        token = APIToken.objects.create(user=create_bot_user, label="bot", token=f"tok-{uuid4().hex}")
        api = APIClient()
        api.credentials(HTTP_X_API_KEY=token.token)
        notes = _prop(workspace, "Notes", "TEXT", bug)
        url = project_url(f"work-items/{issue.id}/work-item-properties/{notes.id}/values/")
        assert api.post(url, {"value": "from a bot"}, format="json").status_code in (200, 201)
        res = api.get(project_url(f"work-items/{issue.id}/work-item-property-values/"))
        assert [row["value"] for row in res.data] == ["from a bot"]
        # A bot member is no workspace admin, so it does not manage the catalogue.
        assert api.post(ws_url("work-item-types/"), {"name": "B"}, format="json").status_code == 403
