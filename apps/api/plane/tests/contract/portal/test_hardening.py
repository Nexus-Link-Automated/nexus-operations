# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Edges of the portal's sign-in, limits and emails: other links and sessions end at sign-in, the link endpoint does
the same work for any address, limits are per contact and per address, emails survive odd titles and quote only
what is still shared, and the status hook never breaks the code that moved a work item."""

from datetime import timedelta
from unittest import mock

import pytest
from django.core import mail
from django.db import connection
from django.test.utils import CaptureQueriesContext
from django.utils import timezone

from plane.db.models import FileAsset, IssueActivity
from plane.nexus.models import CustomerRequest
from plane.portal.auth import PortalWriteThrottle, digest, issue_login_token
from plane.portal.hooks import queue_status_checks
from plane.portal.models import (
    PortalAttachment,
    PortalComment,
    PortalContact,
    PortalLoginToken,
    PortalNotice,
    PortalSession,
    PortalSettings,
)
from plane.portal.services import PortalError, notify_contacts, reply_to_customer
from plane.portal.tasks import (
    check_portal_statuses,
    delete_expired_portal_logins,
    send_login_link,
    send_portal_email,
    send_portal_notices,
)

from .conftest import make_comment, make_customer, make_request


@pytest.fixture
def send_now(settings):
    """Background tasks that send email run in-process."""
    settings.PORTAL_NOTICE_DELAY_SECONDS = 0
    with (
        mock.patch.object(send_portal_email, "delay", side_effect=lambda *a: send_portal_email(*a)),
        mock.patch.object(send_login_link, "delay", side_effect=lambda *a: send_login_link(*a)),
    ):
        yield


@pytest.fixture
def ws(workspace):
    return lambda suffix="": f"/api/v1/workspaces/{workspace.slug}/{suffix}"


def verify(client, token):
    return client.client.post(client.url("auth/verify/"), {"token": token}, format="json")


@pytest.mark.contract
class TestSignIn:
    def test_signing_in_uses_up_the_contacts_other_links(self, world, portal_client):
        older, newer = issue_login_token(world["ada"]), issue_login_token(world["ada"])
        gus_link = issue_login_token(world["gus"])
        assert verify(portal_client(), newer).status_code == 200
        assert verify(portal_client(), older).status_code == 400
        assert not PortalLoginToken.objects.filter(token_hash=digest(older)).exists()
        # Someone else's links are untouched.
        assert verify(portal_client(), gus_link).status_code == 200

    def test_signing_in_ends_the_session_the_browser_already_had(self, world, portal_client):
        client = portal_client(world["ada"])
        before = client.cookie.value
        assert verify(client, issue_login_token(world["ada"])).status_code == 200
        assert client.cookie.value != before
        assert not PortalSession.objects.filter(key_hash=digest(before)).exists()
        assert PortalSession.objects.count() == 1
        client.client.cookies["portal-session"] = before
        assert client.get("me/").status_code == 401

    def test_the_link_request_does_the_same_work_for_any_address(
        self, world, portal_client, smtp, send_now, django_capture_on_commit_callbacks
    ):
        client = portal_client()
        counts = {}
        for email in ("ada@acme.test", "nobody@acme.test"):
            with CaptureQueriesContext(connection) as queries:
                res = client.client.post(client.url("auth/link/"), {"email": email}, format="json")
            assert res.status_code == 202
            counts[email] = len(queries)
        assert counts["ada@acme.test"] == counts["nobody@acme.test"]
        # Nothing about the address was looked at or made during the request...
        assert not PortalLoginToken.objects.exists()
        # ... the background task does it, and only the contact gets an email.
        with django_capture_on_commit_callbacks(execute=True):
            client.client.post(client.url("auth/link/"), {"email": "ada@acme.test"}, format="json")
            client.client.post(client.url("auth/link/"), {"email": "nobody@acme.test"}, format="json")
        assert [m.to for m in mail.outbox] == [["ada@acme.test"]]
        assert PortalLoginToken.objects.count() == 1

    def test_the_link_task_does_nothing_for_a_portal_switched_off_meanwhile(self, world, portal, smtp, send_now):
        PortalSettings.objects.filter(pk=portal.pk).update(enabled=False)
        assert send_login_link(str(portal.pk), "ada@acme.test") is False
        assert mail.outbox == [] and not PortalLoginToken.objects.exists()


@pytest.mark.contract
class TestLimits:
    def test_write_budget_is_per_contact_not_per_session(self, world, portal_client):
        first, second = portal_client(world["ada"]), portal_client(world["ada"])
        with mock.patch.object(PortalWriteThrottle, "rate", "2/minute"):
            assert first.post("requests/", {"title": "One"}).status_code == 201
            assert first.post("requests/", {"title": "Two"}).status_code == 201
            # Signing in again doesn't buy a fresh budget.
            assert second.post("requests/", {"title": "Three"}).status_code == 429
            # Another contact has their own.
            assert portal_client(world["gus"]).post("requests/", {"title": "Gus"}).status_code == 201

    def test_adding_with_an_invite_checks_what_the_invite_endpoint_checks(
        self, world, workspace, ws, admin_client, smtp, send_now, django_capture_on_commit_callbacks
    ):
        initech = make_customer(workspace, "Initech", enabled=False)
        with django_capture_on_commit_callbacks(execute=True):
            res = admin_client.post(
                ws(f"customers/{initech.id}/portal/contacts/"),
                {"email": "bob@initech.test", "invite": True},
                format="json",
            )
        assert res.status_code == 409 and res.data["code"] == "CUSTOMER_DISABLED"
        assert not PortalContact.objects.filter(email="bob@initech.test").exists()
        assert mail.outbox == []

    def test_removing_and_adding_an_address_again_does_not_reset_the_invite_limit(
        self, world, ws, admin_client, smtp, send_now, django_capture_on_commit_callbacks
    ):
        url = ws(f"customers/{world['acme'].id}/portal/contacts/")
        with django_capture_on_commit_callbacks(execute=True):
            res = admin_client.post(url, {"email": "victim@example.test", "invite": True}, format="json")
            assert res.status_code == 201
            assert admin_client.delete(f"{url}{res.data['id']}/").status_code == 204
            again = admin_client.post(url, {"email": "victim@example.test", "invite": True}, format="json")
        assert again.status_code == 429 and again.data["code"] == "INVITE_TOO_SOON"
        assert len(mail.outbox) == 1

    def test_invites_and_asked_for_links_share_the_per_address_limit(
        self, world, ws, admin_client, portal_client, smtp, send_now, django_capture_on_commit_callbacks, settings
    ):
        settings.PORTAL_LINK_LIMIT_PER_EMAIL = 1
        client = portal_client()
        with django_capture_on_commit_callbacks(execute=True):
            client.client.post(client.url("auth/link/"), {"email": "ada@acme.test"}, format="json")
        res = admin_client.post(ws(f"customers/{world['acme'].id}/portal/contacts/{world['ada'].id}/invite/"))
        assert res.status_code == 429
        assert len(mail.outbox) == 1

    def test_invites_per_workspace_are_capped(
        self, world, ws, admin_client, smtp, send_now, django_capture_on_commit_callbacks, settings
    ):
        settings.PORTAL_INVITE_LIMIT_PER_HOUR = 2
        url = ws(f"customers/{world['acme'].id}/portal/contacts/")
        with django_capture_on_commit_callbacks(execute=True):
            codes = [
                admin_client.post(url, {"email": f"p{i}@example.test", "invite": True}, format="json").status_code
                for i in range(3)
            ]
        assert codes == [201, 201, 429]
        assert len(mail.outbox) == 2


@pytest.mark.contract
class TestEmails:
    def test_line_breaks_in_a_title_or_the_portal_name_do_not_lose_emails(
        self, world, portal, smtp, send_now, django_capture_on_commit_callbacks
    ):
        PortalSettings.objects.filter(pk=portal.pk).update(display_name="Acme\nSupport")
        assert send_login_link(str(portal.pk), "ada@acme.test") is True
        assert len(mail.outbox) == 1 and mail.outbox[0].subject == "Your sign-in link for the Acme Support portal"

        odd = make_request(world["acme"], "Export\r\nfails")
        notify_contacts(odd, "status", "done")
        with django_capture_on_commit_callbacks(execute=True):
            send_portal_notices()
        assert len(mail.outbox) == 2 and mail.outbox[1].subject == "Status is now Done: Export fails"

    def share(self, admin_client, workspace, project, world, comment):
        url = (
            f"/api/v1/workspaces/{workspace.slug}/projects/{project.id}/work-items/{world['acme_item'].id}"
            f"/portal/comments/{comment.id}/"
        )
        res = admin_client.post(url, {"customer_request_id": str(world["acme_request"].id)}, format="json")
        assert res.status_code == 201, res.data
        return url

    def test_a_share_stopped_before_the_email_goes_out_is_not_emailed(
        self, world, workspace, project, admin, admin_client, smtp, send_now, django_capture_on_commit_callbacks
    ):
        comment = make_comment(world["acme_item"], admin, "<p>Internal: the client is on the old plan</p>")
        url = self.share(admin_client, workspace, project, world, comment)
        assert admin_client.delete(url).status_code == 204
        with django_capture_on_commit_callbacks(execute=True):
            send_portal_notices()
        assert mail.outbox == []
        assert not PortalNotice.objects.exists()

    def test_a_deleted_shared_comment_is_not_emailed_and_an_edited_one_is_quoted_as_it_is_now(
        self, world, workspace, project, admin, admin_client, smtp, send_now, django_capture_on_commit_callbacks
    ):
        gone = make_comment(world["acme_item"], admin, "<p>Wrong customer, sorry</p>")
        self.share(admin_client, workspace, project, world, gone)
        type(gone).objects.filter(pk=gone.pk).update(deleted_at=timezone.now())
        with django_capture_on_commit_callbacks(execute=True):
            send_portal_notices()
        assert mail.outbox == []

        edited = make_comment(world["acme_item"], admin, "<p>Fixed, with the internal ticket link</p>")
        self.share(admin_client, workspace, project, world, edited)
        edited.comment_html = "<p>Fixed in the next release</p>"
        edited.save()
        PortalNotice.objects.filter(sent_at__isnull=False).delete()  # past the one-email-per-interval gap
        with django_capture_on_commit_callbacks(execute=True):
            send_portal_notices()
        assert len(mail.outbox) == 1
        assert "Fixed in the next release" in mail.outbox[0].body
        assert "internal ticket" not in mail.outbox[0].body

    def test_two_staff_sharing_one_comment_at_once_is_a_conflict_not_an_error(self, world, admin):
        comment = make_comment(world["acme_item"], admin, "<p>Done</p>")
        reply_to_customer(admin, comment, world["acme_request"])
        # The second request checked before the first one saved.
        with mock.patch("plane.portal.services.hasattr", return_value=False, create=True):
            with pytest.raises(PortalError) as error:
                reply_to_customer(admin, comment, world["acme_request"])
        assert error.value.code == "ALREADY_SHARED"
        assert PortalComment.objects.filter(comment=comment).count() == 1


@pytest.mark.contract
class TestFailures:
    def test_the_status_hook_never_breaks_the_caller_even_at_commit(
        self, world, project, django_capture_on_commit_callbacks
    ):
        activity = IssueActivity(
            issue=world["acme_item"], project=project, workspace=project.workspace, field="state", verb="updated"
        )
        with (
            mock.patch.object(check_portal_statuses, "delay", side_effect=ConnectionError("broker down")) as delay,
            mock.patch("plane.portal.hooks.log_exception") as logged,
            django_capture_on_commit_callbacks(execute=True),
        ):
            queue_status_checks([activity])
        assert delay.call_count == 1 and logged.call_count == 1

    def test_storage_that_cannot_sign_urls(self, world, portal_client):
        client = portal_client(world["ada"])
        asset = FileAsset.objects.create(
            attributes={"name": "a.png", "type": "image/png", "size": 1},
            asset=f"{world['acme_item'].workspace_id}/x-a.png",
            size=1,
            workspace_id=world["acme_item"].workspace_id,
            project_id=world["acme_item"].project_id,
            issue=world["acme_item"],
            entity_type=FileAsset.EntityTypeContext.ISSUE_ATTACHMENT,
            is_uploaded=True,
        )
        row = PortalAttachment.objects.create(
            workspace_id=asset.workspace_id, customer_request=world["acme_request"], asset=asset, contact=world["ada"]
        )
        base = f"requests/{world['acme_request'].id}/attachments/"
        with (
            mock.patch("plane.settings.storage.S3Storage.__init__", return_value=None),
            mock.patch("plane.settings.storage.S3Storage.generate_presigned_url", return_value=None),
            mock.patch("plane.settings.storage.S3Storage.generate_presigned_post", return_value=None),
        ):
            res = client.get(f"{base}{row.id}/")
            assert res.status_code == 503 and res.data["code"] == "FILE_UNAVAILABLE"
            res = client.post(base, {"name": "b.png", "type": "image/png", "size": 10})
            assert res.status_code == 503 and res.data["code"] == "UPLOAD_UNAVAILABLE"
        # No half-made file is left counting against the request's limit.
        assert list(PortalAttachment.objects.values_list("pk", flat=True)) == [row.pk]
        assert not FileAsset.all_objects.filter(attributes__name="b.png").exists()

    def test_a_very_long_file_name_is_shortened(self, world, portal_client):
        client = portal_client(world["ada"])
        with (
            mock.patch("plane.settings.storage.S3Storage.__init__", return_value=None),
            mock.patch("plane.settings.storage.S3Storage.generate_presigned_post", return_value={"url": "u"}),
        ):
            res = client.post(
                f"requests/{world['acme_request'].id}/attachments/",
                {"name": "report " * 300 + ".pdf", "type": "application/pdf", "size": 10},
            )
        assert res.status_code == 201, res.data
        name = res.data["attachment"]["name"]
        assert len(name) == 200 and name.endswith(".pdf")
        assert len(PortalAttachment.objects.get(pk=res.data["attachment"]["id"]).asset.asset.name) <= 800


@pytest.mark.contract
class TestIdleSignOut:
    def seen(self, minutes_ago):
        PortalSession.objects.update(last_seen_at=timezone.now() - timedelta(minutes=minutes_ago))

    def test_a_session_unused_past_the_idle_limit_ends(self, world, portal_client, settings):
        settings.PORTAL_SESSION_IDLE_MINUTES = 120
        client = portal_client(world["ada"])
        self.seen(121)
        assert client.get("me/").status_code == 401
        # Ended for good: the row is gone, so coming back later doesn't revive it.
        assert not PortalSession.objects.exists()

    def test_a_session_used_within_the_limit_lives_on_and_its_clock_restarts(self, world, portal_client, settings):
        settings.PORTAL_SESSION_IDLE_MINUTES = 120
        client = portal_client(world["ada"])
        self.seen(119)
        assert client.get("me/").status_code == 200
        assert timezone.now() - PortalSession.objects.get().last_seen_at < timedelta(minutes=1)
        self.seen(119)
        assert client.get("requests/").status_code == 200

    def test_last_seen_is_written_at_most_once_a_minute(self, world, portal_client):
        client = portal_client(world["ada"])
        self.seen(0.5)
        before = PortalSession.objects.get().last_seen_at
        with CaptureQueriesContext(connection) as queries:
            assert client.get("me/").status_code == 200
        assert not [q for q in queries if q["sql"].startswith('UPDATE "portal_sessions"')]
        assert PortalSession.objects.get().last_seen_at == before
        self.seen(2)
        assert client.get("me/").status_code == 200
        assert timezone.now() - PortalSession.objects.get().last_seen_at < timedelta(minutes=1)

    def test_the_absolute_lifetime_still_applies(self, world, portal_client):
        client = portal_client(world["ada"])
        PortalSession.objects.update(expires_at=timezone.now() - timedelta(seconds=1), last_seen_at=timezone.now())
        assert client.get("me/").status_code == 401

    def test_cleanup_removes_idle_sessions(self, world, portal_client, settings):
        settings.PORTAL_SESSION_IDLE_MINUTES = 120
        portal_client(world["ada"])
        busy = portal_client(world["gus"])
        PortalSession.objects.filter(contact=world["ada"]).update(last_seen_at=timezone.now() - timedelta(minutes=121))
        delete_expired_portal_logins()
        assert list(PortalSession.objects.values_list("contact_id", flat=True)) == [world["gus"].pk]
        assert busy.get("me/").status_code == 200


@pytest.mark.contract
class TestRequestCap:
    def test_new_requests_per_contact_are_capped_across_sessions(self, world, portal_client, settings):
        settings.PORTAL_REQUESTS_PER_CONTACT_PER_HOUR = 2
        first, second = portal_client(world["ada"]), portal_client(world["ada"])
        assert first.post("requests/", {"title": "One"}).status_code == 201
        assert second.post("requests/", {"title": "Two"}).status_code == 201
        for client in (first, second):
            res = client.post("requests/", {"title": "Three"})
            assert res.status_code == 429 and res.data["code"] == "REQUEST_LIMIT"
        assert not CustomerRequest.objects.filter(name="Three").exists()
        # Other contacts have their own.
        assert portal_client(world["gus"]).post("requests/", {"title": "Gus"}).status_code == 201

    def test_invalid_requests_do_not_use_up_the_cap(self, world, portal_client, settings):
        settings.PORTAL_REQUESTS_PER_CONTACT_PER_HOUR = 1
        client = portal_client(world["ada"])
        assert client.post("requests/", {"title": ""}).status_code == 400
        assert client.post("requests/", {"title": "Real"}).status_code == 201
