# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""What a signed-in contact can see and do: their own customer's requests, the portal status, portal-visible
comments; and nothing else."""

from uuid import uuid4

import pytest
from django.utils import timezone

from plane.db.models import IntakeIssue, IssueAssignee, IssueComment, IssueSubscriber, Label, IssueLabel
from plane.nexus.models import CustomerRequest, CustomerWorkItem
from plane.portal.bot import BOT_TYPE
from plane.portal.models import PortalComment, PortalSettings

from .conftest import make_comment, make_contact, make_request, no_tasks, session_client_for, state


def share(comment, customer_request, source="staff", contact=None):
    return PortalComment.objects.create(
        workspace_id=comment.workspace_id,
        customer_request=customer_request,
        comment=comment,
        source=source,
        contact=contact,
        author_name=contact.name if contact else "",
    )


@pytest.mark.contract
class TestRequests:
    def test_list_shows_only_the_contacts_own_customer(self, world, portal_client):
        make_request(world["acme"], "Second Acme request")
        client = portal_client(world["ada"])
        res = client.get("requests/")
        assert res.status_code == 200
        assert sorted(r["title"] for r in res.data["results"]) == ["Export fails", "Second Acme request"]
        assert res.data["total"] == 2 and res.data["next_offset"] is None
        gus = portal_client(world["gus"]).get("requests/")
        assert [r["title"] for r in gus.data["results"]] == ["Invoice wrong"]

    def test_status_comes_from_the_state_group_not_the_state_name(self, world, project, portal_client):
        client = portal_client(world["ada"])
        item = world["acme_item"]
        expected = {"unstarted": "received", "started": "in_progress", "completed": "done", "cancelled": "closed"}
        for group, status in expected.items():
            item.state = state(project, group)
            item.save()
            row = client.get("requests/").data["results"][0]
            assert row["status"] == status
            detail = client.get(f"requests/{world['acme_request'].id}/").data
            assert detail["status"] == status
            assert "Doing" not in str(detail) and "Shipped" not in str(detail)

    def test_detail_names_nothing_internal(self, world, project, portal_client, admin):
        item = world["acme_item"]
        IssueAssignee.objects.create(issue=item, assignee=admin, project=project, workspace=project.workspace)
        label = Label.objects.create(name="secret-label", project=project, workspace=project.workspace)
        IssueLabel.objects.create(issue=item, label=label, project=project, workspace=project.workspace)
        detail = portal_client(world["ada"]).get(f"requests/{world['acme_request'].id}/").data
        assert set(detail) == {"id", "title", "status", "created_at", "updated_at", "description_html", "can_comment"}
        flat = str(detail)
        for secret in ("secret-label", admin.email, str(admin.id), str(item.id), "SUP", "Todo"):
            assert secret not in flat

    def test_another_customers_request_is_not_found(self, world, portal_client):
        client = portal_client(world["ada"])
        theirs = world["globex_request"].id
        for path in (f"requests/{theirs}/", f"requests/{theirs}/comments/", f"requests/{uuid4()}/"):
            assert client.get(path).status_code == 404, path
        with no_tasks():
            res = client.post(f"requests/{theirs}/comments/", {"body": "Let me in"})
        assert res.status_code == 404
        assert not IssueComment.objects.filter(issue=world["globex_item"]).exists()

    def test_a_request_from_another_workspace_is_not_found(self, world, portal_client, other_workspace):
        from .conftest import make_customer

        workspace, _ = other_workspace
        PortalSettings.objects.create(workspace=workspace, enabled=True)
        elsewhere = make_request(make_customer(workspace, "Acme"), "Elsewhere")
        assert portal_client(world["ada"]).get(f"requests/{elsewhere.id}/").status_code == 404

    def test_archived_and_deleted_requests(self, world, portal_client):
        client = portal_client(world["ada"])
        CustomerRequest.objects.filter(pk=world["acme_request"].pk).update(archived_at=timezone.now())
        assert client.get(f"requests/{world['acme_request'].id}/").data["status"] == "closed"
        CustomerRequest.objects.filter(pk=world["acme_request"].pk).update(deleted_at=timezone.now())
        assert client.get(f"requests/{world['acme_request'].id}/").status_code == 404
        assert client.get("requests/").data["results"] == []

    def test_paging(self, world, portal_client):
        for i in range(55):
            make_request(world["acme"], f"Request {i}")
        client = portal_client(world["ada"])
        first = client.get("requests/").data
        assert len(first["results"]) == 50 and first["total"] == 56 and first["next_offset"] == 50
        second = client.get("requests/", data={"offset": 50}).data
        assert len(second["results"]) == 6 and second["next_offset"] is None
        assert client.get("requests/", data={"offset": "junk"}).status_code == 200

    def test_staff_description_is_reduced_to_safe_html(self, world, portal_client):
        CustomerRequest.objects.filter(pk=world["acme_request"].pk).update(
            description_html='<p onclick="x()">Hi <mention-component entity_identifier="u1"></mention-component>'
            '<script>alert(1)</script><a href="javascript:alert(1)">x</a><img src="/api/assets/1"></p>'
        )
        html = portal_client(world["ada"]).get(f"requests/{world['acme_request'].id}/").data["description_html"]
        for bad in ("onclick", "script", "mention", "javascript", "img", "u1"):
            assert bad not in html
        assert html.startswith("<p>Hi")


@pytest.mark.contract
class TestCreateRequest:
    def test_create_without_an_intake_project(self, world, portal_client):
        client = portal_client(world["ada"])
        res = client.post("requests/", {"title": "  New one ", "description": "Line 1\nLine <2>\n\nPara"})
        assert res.status_code == 201
        assert res.data["title"] == "New one" and res.data["status"] == "received"
        assert res.data["can_comment"] is False
        assert res.data["description_html"] == "<p>Line 1<br>Line &lt;2&gt;</p><p>Para</p>"
        created = CustomerRequest.objects.get(pk=res.data["id"])
        assert created.customer_id == world["acme"].id
        assert created.created_by.is_bot and created.created_by.bot_type == BOT_TYPE
        # No work item yet, so no comments.
        res = client.post(f"requests/{created.id}/comments/", {"body": "Hello?"})
        assert res.status_code == 409 and res.data["code"] == "NO_WORK_ITEM"

    def test_create_with_an_intake_project(self, world, project, portal, portal_client, make_user, admin):
        lead = make_user(15, workspace=project.workspace, project=project)
        project.intake_view = True
        project.project_lead = lead
        project.save()
        PortalSettings.objects.filter(pk=portal.pk).update(intake_project=project)
        client = portal_client(world["ada"])
        with no_tasks():
            res = client.post("requests/", {"title": "Needs triage", "description": "Please look"})
        assert res.status_code == 201 and res.data["can_comment"] is True
        link = CustomerWorkItem.objects.get(customer_request_id=res.data["id"])
        intake = IntakeIssue.objects.get(issue=link.issue)
        assert intake.source_email == "ada@acme.test" and intake.external_source == "portal"
        assert link.issue.state.group == "triage" and link.issue.created_by.is_bot
        assert IssueSubscriber.objects.filter(issue=link.issue, subscriber=lead).exists()
        assert client.get(f"requests/{res.data['id']}/").data["status"] == "received"

    def test_create_with_an_intake_project_without_intake(self, world, project, portal, portal_client, admin):
        project.default_assignee = admin
        project.save()
        PortalSettings.objects.filter(pk=portal.pk).update(intake_project=project)
        with no_tasks() as activity:
            res = portal_client(world["ada"]).post("requests/", {"title": "Straight in"})
        assert res.status_code == 201
        issue = CustomerWorkItem.objects.get(customer_request_id=res.data["id"]).issue
        assert issue.state.default and not IntakeIssue.objects.filter(issue=issue).exists()
        assert list(issue.assignees.all()) == [admin]
        # The activity is queued when the transaction commits (never in these tests' transaction).
        assert activity.delay.call_count == 0

    def test_writes_are_authored_by_the_portal_bot_even_with_a_plane_session(self, world, portal_client, admin):
        client = portal_client(world["ada"])
        # The same browser is also signed in to Plane as staff.
        client.client.cookies.update(session_client_for(admin).cookies)
        res = client.post("requests/", {"title": "From a shared browser"})
        assert res.status_code == 201
        assert CustomerRequest.objects.get(pk=res.data["id"]).created_by != admin

    def test_validation(self, world, portal_client):
        client = portal_client(world["ada"])
        for body in ({}, {"title": "  "}, {"title": 5}, {"title": "x" * 256}, {"title": "ok", "description": 5}):
            assert client.post("requests/", body).status_code == 400, body
        assert client.post("requests/", {"title": "ok", "description": "x" * 20001}).status_code == 400
        assert not CustomerRequest.objects.filter(name="ok").exists()


@pytest.mark.contract
class TestComments:
    def test_only_shared_comments_are_visible(self, world, portal_client, admin):
        item = world["acme_item"]
        make_comment(item, admin, "<p>Internal: customer is difficult</p>")
        shared = make_comment(item, admin, "<p>We found the bug</p>")
        share(shared, world["acme_request"])
        rows = portal_client(world["ada"]).get(f"requests/{world['acme_request'].id}/comments/").data
        assert [r["body_html"] for r in rows] == ["<p>We found the bug</p>"]
        assert rows[0]["author_name"] == "Acme Support" and rows[0]["from_customer"] is False
        assert set(rows[0]) == {"id", "body_html", "from_customer", "author_name", "mine", "created_at"}
        assert admin.display_name not in str(rows)

    def test_a_comment_shared_with_one_request_stays_off_another(self, world, portal_client, admin):
        # One work item linked to both customers' requests.
        item = world["acme_item"]
        globex_request = make_request(world["globex"], "Same bug", item)
        for_acme = make_comment(item, admin, "<p>For Acme</p>")
        for_globex = make_comment(item, admin, "<p>For Globex</p>")
        share(for_acme, world["acme_request"])
        share(for_globex, globex_request)
        acme = portal_client(world["ada"]).get(f"requests/{world['acme_request'].id}/comments/").data
        globex = portal_client(world["gus"]).get(f"requests/{globex_request.id}/comments/").data
        assert [r["body_html"] for r in acme] == ["<p>For Acme</p>"]
        assert [r["body_html"] for r in globex] == ["<p>For Globex</p>"]

    def test_deleted_comments_and_unlinked_work_items_disappear(self, world, portal_client, admin):
        item = world["acme_item"]
        gone = make_comment(item, admin, "<p>Deleted later</p>")
        share(gone, world["acme_request"])
        IssueComment.objects.filter(pk=gone.pk).update(deleted_at=timezone.now())
        kept = make_comment(item, admin, "<p>Visible until unlinked</p>")
        share(kept, world["acme_request"])
        client = portal_client(world["ada"])
        url = f"requests/{world['acme_request'].id}/comments/"
        assert [r["body_html"] for r in client.get(url).data] == ["<p>Visible until unlinked</p>"]
        CustomerWorkItem.objects.filter(customer_request=world["acme_request"]).delete()
        assert client.get(url).data == []

    def test_contact_comment_goes_to_the_work_item_as_the_portal_bot(self, world, portal_client):
        client = portal_client(world["ada"])
        with no_tasks():
            res = client.post(f"requests/{world['acme_request'].id}/comments/", {"body": "Still <broken>"})
        assert res.status_code == 201
        assert res.data["mine"] is True and res.data["from_customer"] is True and res.data["author_name"] == "Ada"
        comment = IssueComment.objects.get(pk=res.data["id"])
        assert comment.issue_id == world["acme_item"].id
        assert comment.actor.is_bot and comment.actor.bot_type == BOT_TYPE
        assert comment.comment_html == "<p>Still &lt;broken&gt;</p>"
        assert comment.external_source == "portal" and comment.external_id == str(world["ada"].id)
        # Not a "public" comment: those show on published project boards.
        assert comment.access == "INTERNAL"
        row = comment.portal_visibility
        assert row.contact == world["ada"] and row.author_name == "Ada" and row.source == "portal"
        # Another contact of the same customer sees it, not as theirs.
        bea = make_contact(world["acme"], "bea@acme.test", "Bea")
        rows = portal_client(bea).get(f"requests/{world['acme_request'].id}/comments/").data
        assert rows[0]["author_name"] == "Ada" and rows[0]["mine"] is False

    def test_comment_activity_notifies_staff_as_a_normal_comment(
        self, world, project, portal_client, make_user, django_capture_on_commit_callbacks
    ):
        """The portal comment runs through Plane's own activity and notification tasks, so subscribed staff get an
        in-app notification from the portal bot."""
        from unittest import mock

        from plane.bgtasks.issue_activities_task import issue_activity
        from plane.bgtasks.notification_task import notifications
        from plane.db.models import Notification

        staff = make_user(15, workspace=project.workspace, project=project)
        IssueSubscriber.objects.create(issue=world["acme_item"], subscriber=staff, project=project)
        client = portal_client(world["ada"])
        with (
            mock.patch("plane.portal.services.issue_activity") as activity,
            django_capture_on_commit_callbacks(execute=True),
        ):
            res = client.post(f"requests/{world['acme_request'].id}/comments/", {"body": "Any news?"})
        assert res.status_code == 201
        kwargs = activity.delay.call_args.kwargs
        assert kwargs["type"] == "comment.activity.created" and kwargs["notification"] is True
        bot_id = IssueComment.objects.get(pk=res.data["id"]).actor_id
        assert kwargs["actor_id"] == str(bot_id)
        with mock.patch("plane.bgtasks.issue_activities_task.notifications") as notify:
            issue_activity(**kwargs)
        notifications(**{**notify.delay.call_args.kwargs})
        note = Notification.objects.get(receiver=staff)
        assert note.triggered_by_id == bot_id and note.entity_identifier == world["acme_item"].id

    def test_validation(self, world, portal_client):
        client = portal_client(world["ada"])
        url = f"requests/{world['acme_request'].id}/comments/"
        for body in ({}, {"body": " "}, {"body": 3}, {"body": "x" * 20001}):
            assert client.post(url, body).status_code == 400, body
