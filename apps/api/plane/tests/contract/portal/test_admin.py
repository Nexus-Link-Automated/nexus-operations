# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Staff endpoints: workspace portal settings, a customer's portal and contacts, invites, and "Reply to customer"."""

import re
from unittest import mock

import pytest
from django.core import mail

from plane.db.models import Project
from plane.portal.models import PortalComment, PortalContact, PortalCustomer, PortalNotice, PortalSession
from plane.portal.tasks import send_portal_email

from .conftest import (
    ADMIN,
    GUEST,
    MEMBER,
    client_for,
    make_comment,
    make_contact,
    make_customer,
    session_client_for,
)


@pytest.fixture
def ws(workspace):
    return lambda suffix="": f"/api/v1/workspaces/{workspace.slug}/{suffix}"


@pytest.fixture
def app_ws(workspace):
    return lambda suffix="": f"/api/workspaces/{workspace.slug}/{suffix}"


@pytest.fixture
def roles(workspace, project, make_user):
    """PAT clients for each role, and someone from another workspace."""
    from plane.db.models import User, Workspace, WorkspaceMember

    member = make_user(MEMBER, workspace=workspace, project=project)
    guest = make_user(GUEST, workspace=workspace, project=project)
    other_owner = User.objects.create(email="o@other.test", username="other-owner")
    other = Workspace.objects.create(name="O", slug="other-ws", owner=other_owner)
    WorkspaceMember.objects.create(workspace=other, member=other_owner, role=ADMIN)
    return {
        "member": client_for(member),
        "guest": client_for(guest),
        "outsider": client_for(other_owner),
        "member_user": member,
        "guest_user": guest,
    }


@pytest.fixture
def send_now():
    with mock.patch.object(send_portal_email, "delay", side_effect=lambda *a: send_portal_email(*a)):
        yield


@pytest.mark.contract
class TestPortalSettings:
    def test_read_and_change(self, workspace, project, ws, admin_client, smtp):
        res = admin_client.get(ws("portal-settings/"))
        assert res.status_code == 200
        assert res.data["enabled"] is False and res.data["email_configured"] is True
        assert re.fullmatch(r"http://localhost/spaces/portal/[\w-]+/", res.data["portal_url"])
        res = admin_client.patch(
            ws("portal-settings/"),
            {
                "enabled": True,
                "display_name": " Acme Help ",
                "logo_url": "https://cdn.example.test/l.png",
                "intake_project_id": str(project.id),
            },
            format="json",
        )
        assert res.status_code == 200
        assert res.data["enabled"] and res.data["display_name"] == "Acme Help"
        assert res.data["intake_project_id"] == str(project.id)
        res = admin_client.patch(ws("portal-settings/"), {"intake_project_id": None, "logo_url": ""}, format="json")
        assert res.data["intake_project_id"] is None and res.data["logo_url"] == ""

    def test_validation(self, workspace, ws, admin_client, other_workspace, project):
        other, owner = other_workspace
        foreign = Project.objects.create(name="F", identifier="FF", workspace=other, created_by=owner)
        cases = [
            ({"enabled": "yes"}, 400),
            ({"display_name": "x" * 256}, 400),
            ({"logo_url": "http://insecure.test/l.png"}, 400),
            ({"logo_url": "javascript:alert(1)"}, 400),
            ({"intake_project_id": str(foreign.id)}, 404),
            ({"intake_project_id": "not-a-uuid"}, 404),
        ]
        for body, code in cases:
            assert admin_client.patch(ws("portal-settings/"), body, format="json").status_code == code, body

    def test_permissions(self, ws, roles, admin_client):
        assert roles["member"].get(ws("portal-settings/")).status_code == 200
        assert roles["member"].patch(ws("portal-settings/"), {"enabled": True}, format="json").status_code == 403
        assert roles["guest"].get(ws("portal-settings/")).status_code == 403
        assert roles["outsider"].get(ws("portal-settings/")).status_code == 403

    def test_turning_the_portal_off_ends_every_session(self, world, ws, admin_client, portal_client):
        client = portal_client(world["ada"])
        portal_client(world["gus"])
        assert PortalSession.objects.count() == 2
        assert admin_client.patch(ws("portal-settings/"), {"enabled": False}, format="json").status_code == 200
        assert PortalSession.objects.count() == 0
        admin_client.patch(ws("portal-settings/"), {"enabled": True}, format="json")
        assert client.get("me/").status_code == 401

    def test_session_route_with_origin_check(self, workspace, app_ws, admin):
        client = session_client_for(admin)
        assert client.get(app_ws("portal-settings/")).status_code == 200
        res = client.patch(app_ws("portal-settings/"), {"enabled": True}, format="json")
        assert res.status_code == 200
        res = client.patch(
            app_ws("portal-settings/"), {"enabled": False}, format="json", HTTP_ORIGIN="https://evil.test"
        )
        assert res.status_code == 403
        # A personal access token is for /api/v1/ only.
        assert client_for(admin).get(app_ws("portal-settings/")).status_code in (401, 403)


@pytest.mark.contract
class TestCustomerPortal:
    def test_enable_and_contacts(self, world, workspace, ws, roles):
        member = roles["member"]
        initech = make_customer(workspace, "Initech", enabled=False)
        url = ws(f"customers/{initech.id}/portal/")
        res = member.get(url)
        assert res.status_code == 200 and res.data["enabled"] is False and res.data["contacts"] == []
        assert res.data["workspace_enabled"] is True
        assert member.patch(url, {"enabled": True}, format="json").data["enabled"] is True
        res = member.post(url + "contacts/", {"email": " Bob@Initech.TEST ", "name": "Bob"}, format="json")
        assert res.status_code == 201
        assert res.data["email"] == "bob@initech.test" and res.data["last_login_at"] is None
        contact_id = res.data["id"]
        assert [c["name"] for c in member.get(url).data["contacts"]] == ["Bob"]
        res = member.patch(url + f"contacts/{contact_id}/", {"name": "Robert"}, format="json")
        assert res.data["name"] == "Robert"
        assert member.delete(url + f"contacts/{contact_id}/").status_code == 204
        assert not PortalContact.all_objects.filter(pk=contact_id).exists()

    def test_contact_validation(self, world, ws, admin_client):
        url = ws(f"customers/{world['acme'].id}/portal/contacts/")
        assert admin_client.post(url, {}, format="json").status_code == 400
        assert admin_client.post(url, {"email": "not an email"}, format="json").status_code == 400
        assert admin_client.post(url, {"email": "a@b.test", "name": 5}, format="json").status_code == 400
        # One address, one customer, per workspace.
        res = admin_client.post(url, {"email": "GUS@globex.test"}, format="json")
        assert res.status_code == 409 and res.data["code"] == "CONTACT_EXISTS"
        res = admin_client.post(url, {"email": "new@acme.test"}, format="json")
        assert res.status_code == 201 and res.data["name"] == "new"
        detail = ws(f"customers/{world['acme'].id}/portal/contacts/{res.data['id']}/")
        assert admin_client.patch(detail, {"email": "other@acme.test"}, format="json").status_code == 400
        assert admin_client.patch(detail, {"name": ""}, format="json").status_code == 400
        assert admin_client.patch(detail, {"is_active": "no"}, format="json").status_code == 400

    def test_contacts_are_scoped_to_their_customer(self, world, ws, admin_client):
        wrong = ws(f"customers/{world['globex'].id}/portal/contacts/{world['ada'].id}/")
        assert admin_client.get(wrong).status_code == 404
        assert admin_client.delete(wrong).status_code == 404
        assert PortalContact.objects.filter(pk=world["ada"].pk).exists()

    def test_permissions(self, world, ws, roles):
        url = ws(f"customers/{world['acme'].id}/portal/")
        for who in ("guest", "outsider"):
            client = roles[who]
            assert client.get(url).status_code == 403, who
            assert client.patch(url, {"enabled": False}, format="json").status_code == 403, who
            assert client.post(url + "contacts/", {"email": "x@y.test"}, format="json").status_code == 403, who
            assert client.post(url + f"contacts/{world['ada'].id}/invite/").status_code == 403, who
        assert PortalCustomer.objects.get(customer=world["acme"]).enabled

    def test_disabling_a_customer_or_contact_ends_their_sessions(self, world, ws, admin_client, portal_client):
        ada = portal_client(world["ada"])
        gus = portal_client(world["gus"])
        url = ws(f"customers/{world['acme'].id}/portal/")
        assert admin_client.patch(url, {"enabled": False}, format="json").status_code == 200
        assert ada.get("me/").status_code == 401 and gus.get("me/").status_code == 200
        assert not PortalSession.objects.filter(contact=world["ada"]).exists()
        res = admin_client.patch(
            ws(f"customers/{world['globex'].id}/portal/contacts/{world['gus'].id}/"),
            {"is_active": False},
            format="json",
        )
        assert res.status_code == 200 and gus.get("me/").status_code == 401
        assert not PortalSession.objects.exists()

    def test_removing_a_contact_keeps_their_comments(self, world, ws, admin_client, portal_client):
        from .conftest import no_tasks

        with no_tasks():
            res = portal_client(world["ada"]).post(f"requests/{world['acme_request'].id}/comments/", {"body": "Mine"})
        admin_client.delete(ws(f"customers/{world['acme'].id}/portal/contacts/{world['ada'].id}/"))
        row = PortalComment.objects.get(comment_id=res.data["id"])
        assert row.contact is None and row.author_name == "Ada"


@pytest.mark.contract
class TestInvites:
    def test_invite_sends_a_sign_in_link(
        self, world, ws, admin_client, smtp, send_now, portal_client, django_capture_on_commit_callbacks
    ):
        url = ws(f"customers/{world['acme'].id}/portal/contacts/{world['ada'].id}/invite/")
        with django_capture_on_commit_callbacks(execute=True):
            res = admin_client.post(url)
        assert res.status_code == 200 and res.data["invited_at"]
        assert len(mail.outbox) == 1 and "invited" in mail.outbox[0].subject
        token = re.search(r"verify#token=([\w-]+)", mail.outbox[0].body).group(1)
        client = portal_client()
        assert client.client.post(client.url("auth/verify/"), {"token": token}, format="json").status_code == 200
        # A second invite within the minute is refused.
        assert admin_client.post(url).status_code == 429

    def test_add_with_invite(self, world, ws, admin_client, smtp, send_now, django_capture_on_commit_callbacks):
        with django_capture_on_commit_callbacks(execute=True):
            res = admin_client.post(
                ws(f"customers/{world['acme'].id}/portal/contacts/"),
                {"email": "cy@acme.test", "name": "Cy", "invite": True},
                format="json",
            )
        assert res.status_code == 201 and mail.outbox[0].to == ["cy@acme.test"]

    def test_invite_refusals(self, world, workspace, ws, admin_client, smtp, portal):
        url = lambda c, p: ws(f"customers/{c.id}/portal/contacts/{p.id}/invite/")  # noqa: E731
        off = make_contact(world["acme"], "off@acme.test", is_active=False)
        assert admin_client.post(url(world["acme"], off)).data["code"] == "CONTACT_INACTIVE"
        initech = make_customer(workspace, "Initech", enabled=False)
        bob = make_contact(initech, "bob@initech.test")
        assert admin_client.post(url(initech, bob)).data["code"] == "CUSTOMER_DISABLED"
        type(portal).objects.filter(pk=portal.pk).update(enabled=False)
        assert admin_client.post(url(world["acme"], world["ada"])).data["code"] == "PORTAL_DISABLED"
        assert mail.outbox == []

    def test_invite_without_email_set_up(self, world, ws, admin_client):
        with mock.patch("plane.portal.views.admin.get_email_configuration", return_value=("",) * 7):
            res = admin_client.post(ws(f"customers/{world['acme'].id}/portal/contacts/{world['ada'].id}/invite/"))
        assert res.status_code == 409 and res.data["code"] == "EMAIL_NOT_CONFIGURED"


@pytest.mark.contract
class TestReplyToCustomer:
    def path(self, ws, project, item, suffix=""):
        return ws(f"projects/{project.id}/work-items/{item.id}/portal/{suffix}")

    def test_member_shares_their_own_comment(self, world, project, ws, roles, portal_client):
        member, member_user = roles["member"], roles["member_user"]
        item = world["acme_item"]
        info = member.get(self.path(ws, project, item))
        assert info.status_code == 200 and info.data["can_reply"] is True
        assert info.data["requests"] == [
            {
                "id": str(world["acme_request"].id),
                "name": "Export fails",
                "customer_id": str(world["acme"].id),
                "customer_name": "Acme",
            }
        ]
        comment = make_comment(item, member_user, "<p>Fixed in the next release</p>")
        res = member.post(
            self.path(ws, project, item, f"comments/{comment.id}/"),
            {"customer_request_id": str(world["acme_request"].id)},
            format="json",
        )
        assert res.status_code == 201 and res.data["source"] == "staff"
        assert PortalNotice.objects.filter(contact=world["ada"], kind="reply").count() == 1
        rows = portal_client(world["ada"]).get(f"requests/{world['acme_request'].id}/comments/").data
        assert [r["body_html"] for r in rows] == ["<p>Fixed in the next release</p>"]
        info = member.get(self.path(ws, project, item)).data
        assert info["comments"][0]["comment_id"] == str(comment.id)
        # Unshare.
        assert member.delete(self.path(ws, project, item, f"comments/{comment.id}/")).status_code == 204
        assert portal_client(world["ada"]).get(f"requests/{world['acme_request'].id}/comments/").data == []

    def test_guests_and_project_guests_cannot(self, world, project, workspace, ws, roles, make_user):
        item = world["acme_item"]
        comment = make_comment(item, roles["guest_user"])
        body = {"customer_request_id": str(world["acme_request"].id)}
        url = self.path(ws, project, item, f"comments/{comment.id}/")
        assert roles["guest"].post(url, body, format="json").status_code == 403
        assert roles["guest"].get(self.path(ws, project, item)).status_code == 403
        # A workspace member who is only a guest in this project
        # (who can see every work item in it).
        project.guest_view_all_features = True
        project.save()
        project_guest = make_user(MEMBER, workspace=workspace, project=project, project_role=GUEST)
        own = make_comment(item, project_guest)
        res = client_for(project_guest).post(self.path(ws, project, item, f"comments/{own.id}/"), body, format="json")
        assert res.status_code == 403
        # A workspace member outside the project can't see the work item at all.
        outsider = make_user(MEMBER, workspace=workspace)
        assert client_for(outsider).get(self.path(ws, project, item)).status_code == 404
        assert roles["outsider"].post(url, body, format="json").status_code == 403
        assert not PortalComment.objects.exists()

    def test_someone_elses_comment_needs_a_project_admin(self, world, project, ws, roles, admin_client, admin):
        item = world["acme_item"]
        admins_comment = make_comment(item, admin)
        body = {"customer_request_id": str(world["acme_request"].id)}
        res = roles["member"].post(self.path(ws, project, item, f"comments/{admins_comment.id}/"), body, format="json")
        assert res.status_code == 403
        members_comment = make_comment(item, roles["member_user"])
        res = admin_client.post(self.path(ws, project, item, f"comments/{members_comment.id}/"), body, format="json")
        assert res.status_code == 201

    def test_refusals(self, world, project, workspace, ws, admin_client, admin):
        item = world["acme_item"]
        comment = make_comment(item, admin)
        url = self.path(ws, project, item, f"comments/{comment.id}/")
        # A request the item isn't linked through, a missing one, nonsense.
        for request_id in (str(world["globex_request"].id), None, "nope"):
            res = admin_client.post(url, {"customer_request_id": request_id}, format="json")
            assert res.status_code == 404, request_id
        # A customer without the portal.
        PortalCustomer.objects.filter(customer=world["acme"]).update(enabled=False)
        res = admin_client.post(url, {"customer_request_id": str(world["acme_request"].id)}, format="json")
        assert res.status_code == 404
        assert admin_client.get(self.path(ws, project, item)).data["can_reply"] is False
        PortalCustomer.objects.filter(customer=world["acme"]).update(enabled=True)
        body = {"customer_request_id": str(world["acme_request"].id)}
        assert admin_client.post(url, body, format="json").status_code == 201
        assert admin_client.post(url, body, format="json").status_code == 409
        # A comment from another work item, through this one's URL.
        other = make_comment(world["globex_item"], admin)
        res = admin_client.post(self.path(ws, project, item, f"comments/{other.id}/"), body, format="json")
        assert res.status_code == 404

    def test_bot_comments_cannot_be_shared(self, world, project, ws, admin_client):
        from plane.coding.bot import coding_bot

        comment = make_comment(world["acme_item"], coding_bot(world["acme"].workspace))
        res = admin_client.post(
            self.path(ws, project, world["acme_item"], f"comments/{comment.id}/"),
            {"customer_request_id": str(world["acme_request"].id)},
            format="json",
        )
        assert res.status_code == 400 and res.data["code"] == "BOT_COMMENT"

    def test_portal_comments_cannot_be_unshared_by_staff(self, world, project, ws, admin_client, portal_client):
        from .conftest import no_tasks

        with no_tasks():
            res = portal_client(world["ada"]).post(
                f"requests/{world['acme_request'].id}/comments/", {"body": "From Ada"}
            )
        url = self.path(ws, project, world["acme_item"], f"comments/{res.data['id']}/")
        assert admin_client.delete(url).status_code == 404
        assert PortalComment.objects.filter(comment_id=res.data["id"]).exists()

    def test_web_session_route(self, world, project, app_ws, roles):
        client = session_client_for(roles["member_user"])
        comment = make_comment(world["acme_item"], roles["member_user"])
        url = app_ws(f"projects/{project.id}/work-items/{world['acme_item'].id}/portal/")
        assert client.get(url).status_code == 200
        res = client.post(
            url + f"comments/{comment.id}/", {"customer_request_id": str(world["acme_request"].id)}, format="json"
        )
        assert res.status_code == 201

    def test_nothing_when_the_workspace_portal_is_off(self, world, project, ws, admin_client, portal):
        type(portal).objects.filter(pk=portal.pk).update(enabled=False)
        data = admin_client.get(self.path(ws, project, world["acme_item"])).data
        assert data["requests"] == [] and data["can_reply"] is False
