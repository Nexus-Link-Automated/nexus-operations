# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Portal sign-in: emailed links, the portal session cookie, CSRF, and what ends a session."""

import re
from datetime import timedelta
from unittest import mock

import pytest
from django.core import mail
from django.test import override_settings
from django.utils import timezone

from plane.portal.auth import digest, issue_login_token
from plane.portal.models import PortalContact, PortalCustomer, PortalLoginToken, PortalSession, PortalSettings
from plane.portal.tasks import send_login_link, send_portal_email

from .conftest import make_contact, make_customer

GENERIC = "If this address is registered, we sent a sign-in link to it."
TOKEN_IN_LINK = re.compile(r"/spaces/portal/([\w-]+)/verify#token=([\w-]+)")


def ask_link(client, email, **extra):
    return client.client.post(client.url("auth/link/"), {"email": email}, format="json", **extra)


@pytest.fixture
def send_now():
    """Run the email tasks in-process when the view's transaction commits."""
    with (
        mock.patch.object(send_portal_email, "delay", side_effect=lambda *a: send_portal_email(*a)),
        mock.patch.object(send_login_link, "delay", side_effect=lambda *a: send_login_link(*a)),
    ):
        yield


@pytest.mark.contract
class TestSignInLinks:
    def test_registered_contact_gets_a_single_use_link(
        self, world, portal, portal_client, smtp, send_now, django_capture_on_commit_callbacks
    ):
        client = portal_client()
        with django_capture_on_commit_callbacks(execute=True):
            res = ask_link(client, "  ADA@acme.test ")
        assert res.status_code == 202 and res.data["message"] == GENERIC
        assert len(mail.outbox) == 1
        email = mail.outbox[0]
        assert email.to == ["ada@acme.test"] and "Acme Support" in email.subject
        key, token = TOKEN_IN_LINK.search(email.body).groups()
        assert key == portal.key
        # Only the hash is stored.
        assert PortalLoginToken.objects.filter(token_hash=digest(token)).exists()
        assert not PortalLoginToken.objects.filter(token_hash=token).exists()

        res = client.client.post(client.url("auth/verify/"), {"token": token}, format="json")
        assert res.status_code == 200
        assert res.data["contact"] == {"name": "Ada", "email": "ada@acme.test"}
        assert res.data["customer"] == {"name": "Acme"}
        cookie = res.cookies["portal-session"]
        assert cookie["httponly"] and cookie["path"] == "/api/portal/" and cookie["samesite"] == "Lax"
        assert 0 < int(cookie["max-age"]) <= 12 * 3600
        world["ada"].refresh_from_db()
        assert world["ada"].last_login_at is not None

        again = portal_client().client.post(client.url("auth/verify/"), {"token": token}, format="json")
        assert again.status_code == 400 and again.data["code"] == "INVALID_LINK"

    def test_unknown_inactive_or_disabled_addresses_get_the_same_answer_and_no_email(
        self, world, workspace, portal_client, smtp, send_now, django_capture_on_commit_callbacks
    ):
        make_contact(world["acme"], "off@acme.test", is_active=False)
        initech = make_customer(workspace, "Initech", enabled=False)
        make_contact(initech, "bob@initech.test")
        client = portal_client()
        answers = []
        with django_capture_on_commit_callbacks(execute=True):
            for email in ("nobody@acme.test", "off@acme.test", "bob@initech.test"):
                res = ask_link(client, email)
                answers.append((res.status_code, res.data))
        assert answers == [(202, {"message": GENERIC})] * 3
        assert mail.outbox == []
        assert not PortalLoginToken.objects.exists()

    def test_bad_input(self, portal_client, portal):
        client = portal_client()
        for body in ({}, {"email": ""}, {"email": "no-at-sign"}, {"email": ["a@b.c"]}, {"email": "a@" + "x" * 300}):
            res = client.client.post(client.url("auth/link/"), body, format="json")
            assert res.status_code == 400, body

    def test_links_per_address_are_limited_without_telling(
        self, world, portal_client, smtp, send_now, django_capture_on_commit_callbacks
    ):
        client = portal_client()
        with django_capture_on_commit_callbacks(execute=True):
            answers = [ask_link(client, "ada@acme.test").status_code for _ in range(5)]
        assert answers == [202] * 5
        assert len(mail.outbox) == 3

    @override_settings(PORTAL_LINK_LIMIT_PER_IP=4)
    def test_link_requests_per_client_ip_are_limited(self, world, portal_client):
        client = portal_client()
        codes = [ask_link(client, f"x{i}@nowhere.test").status_code for i in range(6)]
        assert codes[:4] == [202] * 4 and codes[4:] == [429, 429]
        # Guessing tokens counts against the same budget.
        assert client.client.post(client.url("auth/verify/"), {"token": "x"}, format="json").status_code == 429

    def test_expired_used_foreign_and_malformed_tokens(self, world, portal, portal_client, other_workspace):
        client = portal_client()
        expired = issue_login_token(world["ada"])
        PortalLoginToken.objects.filter(token_hash=digest(expired)).update(expires_at=timezone.now())
        workspace, _ = other_workspace
        other_portal = PortalSettings.objects.create(workspace=workspace, enabled=True)
        stranger = make_contact(make_customer(workspace, "Other Co"), "s@other.test")
        foreign = issue_login_token(stranger)
        for token in (expired, foreign, "", None, 123, "x" * 500, "made-up-token"):
            res = client.client.post(client.url("auth/verify/"), {"token": token}, format="json")
            assert res.status_code == 400, token
        # The other workspace's token still works at its own portal.
        other = portal_client(key=other_portal.key)
        res = other.client.post(other.url("auth/verify/"), {"token": foreign}, format="json")
        assert res.status_code == 200

    def test_token_for_a_contact_deactivated_after_the_email_is_refused(self, world, portal_client):
        token = issue_login_token(world["ada"])
        PortalContact.objects.filter(pk=world["ada"].pk).update(is_active=False)
        client = portal_client()
        assert client.client.post(client.url("auth/verify/"), {"token": token}, format="json").status_code == 400
        assert not PortalSession.objects.exists()

    def test_unknown_and_disabled_portals_are_not_found(self, world, portal, portal_client):
        client = portal_client(key="no-such-portal")
        assert client.get().status_code == 404
        assert ask_link(client, "ada@acme.test").status_code == 404
        PortalSettings.objects.filter(pk=portal.pk).update(enabled=False)
        client = portal_client()
        for res in (client.get(), client.get("me/"), ask_link(client, "ada@acme.test"), client.get("requests/")):
            assert res.status_code == 404

    def test_branding_is_public(self, portal, portal_client):
        PortalSettings.objects.filter(pk=portal.pk).update(logo_url="https://cdn.example.test/logo.png")
        res = portal_client().get()
        assert res.status_code == 200
        assert res.data == {"name": "Acme Support", "logo_url": "https://cdn.example.test/logo.png"}

    def test_cookie_is_secure_when_plane_is_served_over_https(self, world, portal_client, settings):
        settings.SESSION_COOKIE_SECURE = True
        client = portal_client()
        res = client.client.post(client.url("auth/verify/"), {"token": issue_login_token(world["ada"])}, format="json")
        assert res.cookies["portal-session"]["secure"]


@pytest.mark.contract
class TestPortalSession:
    def test_me_needs_a_session(self, world, portal_client):
        client = portal_client()
        res = client.get("me/")
        assert res.status_code == 401
        client.sign_in(world["ada"])
        res = client.get("me/")
        assert res.status_code == 200 and res.data["contact"]["email"] == "ada@acme.test"
        assert res.data["csrf_token"] == client.csrf
        assert res["Cache-Control"] == "no-store, private"
        # The cookie carries a key whose hash is stored, never the key itself.
        assert PortalSession.objects.filter(key_hash=digest(client.cookie.value)).exists()

    def test_plane_session_and_personal_access_tokens_are_refused(self, world, admin, portal_client):
        from .conftest import client_for, session_client_for

        for plane_client in (session_client_for(admin), client_for(admin)):
            for path in ("me/", "requests/", f"requests/{world['acme_request'].id}/"):
                res = plane_client.get(f"/api/portal/{world['acme'].workspace.portal_settings.key}/{path}")
                assert res.status_code == 401, (path, res.status_code)

    def test_a_session_works_only_at_its_own_portal(self, world, portal_client, other_workspace):
        workspace, _ = other_workspace
        other_portal = PortalSettings.objects.create(workspace=workspace, enabled=True)
        client = portal_client(world["ada"])
        res = client.client.get(f"/api/portal/{other_portal.key}/me/")
        assert res.status_code == 401

    def test_expired_session(self, world, portal_client):
        client = portal_client(world["ada"])
        PortalSession.objects.update(expires_at=timezone.now() - timedelta(seconds=1))
        assert client.get("me/").status_code == 401

    def test_logout_ends_the_session(self, world, portal_client):
        client = portal_client(world["ada"])
        stolen = client.cookie.value
        res = client.post("auth/logout/")
        assert res.status_code == 204
        assert res.cookies["portal-session"].value == ""
        assert not PortalSession.objects.exists()
        client.client.cookies["portal-session"] = stolen
        assert client.get("me/").status_code == 401

    @pytest.mark.parametrize(
        "switch_off",
        [
            pytest.param(lambda w: PortalContact.objects.filter(pk=w["ada"].pk).update(is_active=False), id="contact"),
            pytest.param(lambda w: PortalContact.objects.filter(pk=w["ada"].pk).delete(), id="contact-removed"),
            pytest.param(
                lambda w: PortalCustomer.objects.filter(customer=w["acme"]).update(enabled=False), id="customer"
            ),
            pytest.param(
                lambda w: type(w["acme"]).objects.filter(pk=w["acme"].pk).update(deleted_at=timezone.now()),
                id="customer-deleted",
            ),
            pytest.param(
                lambda w: type(w["acme"]).objects.filter(pk=w["acme"].pk).update(archived_at=timezone.now()),
                id="customer-archived",
            ),
        ],
    )
    def test_switching_off_ends_existing_sessions_at_once(self, world, portal_client, switch_off):
        client = portal_client(world["ada"])
        assert client.get("requests/").status_code == 200
        switch_off(world)
        assert client.get("requests/").status_code == 401
        assert client.post("requests/", {"title": "Still here?"}).status_code == 401

    def test_workspace_portal_off_hides_the_portal(self, world, portal, portal_client):
        client = portal_client(world["ada"])
        PortalSettings.objects.filter(pk=portal.pk).update(enabled=False)
        assert client.get("requests/").status_code == 404
        # Back on: an old session is still refused once the admin endpoint ended it (see test_admin).


@pytest.mark.contract
class TestCsrf:
    def test_portal_writes_need_the_session_csrf_token(self, world, portal_client):
        client = portal_client(world["ada"])
        url = f"requests/{world['acme_request'].id}/comments/"
        assert client.post("requests/", {"title": "No token"}, csrf=False).status_code == 403
        res = client.client.post(
            client.url("requests/"), {"title": "Wrong token"}, format="json", HTTP_X_PORTAL_CSRF="0" * 64
        )
        assert res.status_code == 403
        assert client.post(url, {"body": "No token"}, csrf=False).status_code == 403
        # Another contact's token doesn't fit this session.
        other = portal_client(world["gus"])
        res = client.client.post(
            client.url("requests/"), {"title": "Gus's token"}, format="json", HTTP_X_PORTAL_CSRF=other.csrf
        )
        assert res.status_code == 403

    def test_portal_writes_from_another_site_are_refused(self, world, portal_client):
        client = portal_client(world["ada"])
        res = client.post("requests/", {"title": "Cross-site"}, HTTP_ORIGIN="https://evil.test")
        assert res.status_code == 403
        assert ask_link(client, "ada@acme.test", HTTP_ORIGIN="https://evil.test").status_code == 403
        token = issue_login_token(world["ada"])
        res = client.client.post(
            client.url("auth/verify/"), {"token": token}, format="json", HTTP_ORIGIN="https://evil.test"
        )
        assert res.status_code == 403
        assert client.post("auth/logout/", HTTP_ORIGIN="https://evil.test").status_code == 403

    def test_reads_need_no_token(self, world, portal_client):
        client = portal_client(world["ada"])
        res = client.client.get(client.url("requests/"), HTTP_ORIGIN="https://evil.test")
        # Reads are allowed (the browser's same-origin policy keeps the answer from another site).
        assert res.status_code == 200
