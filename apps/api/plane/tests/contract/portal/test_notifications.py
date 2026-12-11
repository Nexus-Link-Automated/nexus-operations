# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Emails to contacts: staff replies and status changes, digested and rate-limited; the status hook in Plane's
activity task; and the cleanup task."""

from datetime import timedelta
from unittest import mock

import pytest
from django.core import mail
from django.utils import timezone

from plane.db.models import IntakeIssue, Intake, IssueActivity
from plane.portal import status as portal_status
from plane.portal.auth import issue_login_token
from plane.portal.hooks import queue_status_checks
from plane.portal.models import (
    PortalContact,
    PortalCustomer,
    PortalLoginToken,
    PortalNotice,
    PortalRequestStatus,
    PortalSession,
    PortalSettings,
)
from plane.portal.services import check_status_changes, notify_contacts, record_statuses
from plane.portal.tasks import (
    check_portal_statuses,
    delete_expired_portal_logins,
    send_portal_email,
    send_portal_notices,
)

from .conftest import make_contact, make_issue, make_request, state


@pytest.fixture
def send_now(settings):
    settings.PORTAL_NOTICE_DELAY_SECONDS = 0
    with mock.patch.object(send_portal_email, "delay", side_effect=lambda *a: send_portal_email(*a)):
        yield


def run_notices(capture):
    with capture(execute=True):
        return send_portal_notices()


@pytest.mark.contract
class TestStatusMapping:
    def test_combine(self):
        c = portal_status.combine
        assert c([]) == "received"
        assert c(["received", "received"]) == "received"
        assert c(["received", "in_progress"]) == "in_progress"
        assert c(["received", "done"]) == "in_progress"
        assert c(["done", "closed"]) == "done"
        assert c(["closed", "closed"]) == "closed"

    def test_items(self):
        assert portal_status.item_status("triage") == "received"
        assert portal_status.item_status("backlog") == "received"
        assert portal_status.item_status(None) == "received"
        assert portal_status.item_status("started") == "in_progress"
        assert portal_status.item_status("triage", -1) == "closed"
        assert portal_status.item_status("triage", 2) == "closed"
        assert portal_status.item_status("triage", -2) == "received"

    def test_declined_intake_item_closes_the_request(self, world, project):
        intake = Intake.objects.create(name="Intake", project=project, workspace=project.workspace)
        IntakeIssue.objects.create(intake=intake, issue=world["acme_item"], project=project, status=-1)
        assert portal_status.request_status(world["acme_request"]) == "closed"

    def test_deleted_items_do_not_count(self, world, project):
        done = make_issue(project, "Done one", state=state(project, "completed"))
        from plane.nexus.models import CustomerWorkItem

        CustomerWorkItem.objects.create(
            workspace=project.workspace, customer=world["acme"], customer_request=world["acme_request"], issue=done
        )
        assert portal_status.request_status(world["acme_request"]) == "in_progress"
        type(world["acme_item"]).objects.filter(pk=world["acme_item"].pk).update(deleted_at=timezone.now())
        assert portal_status.request_status(world["acme_request"]) == "done"


@pytest.mark.contract
class TestUpdateEmails:
    def test_reply_is_emailed_to_each_active_contact(self, world, smtp, send_now, django_capture_on_commit_callbacks):
        make_contact(world["acme"], "bea@acme.test", "Bea")
        make_contact(world["acme"], "off@acme.test", "Off", is_active=False)
        assert notify_contacts(world["acme_request"], "reply", "We fixed it") == 2
        assert run_notices(django_capture_on_commit_callbacks) == 2
        assert sorted(m.to[0] for m in mail.outbox) == ["ada@acme.test", "bea@acme.test"]
        email = mail.outbox[0]
        assert "Export fails" in email.subject and "We fixed it" in email.body
        assert f"/spaces/portal/{world['acme'].workspace.portal_settings.key}/requests/" in email.body
        assert "gus@globex.test" not in [m.to[0] for m in mail.outbox]
        assert not PortalNotice.objects.filter(sent_at__isnull=True).exists()

    def test_updates_close_together_are_one_digest(self, world, smtp, send_now, django_capture_on_commit_callbacks):
        second = make_request(world["acme"], "Second request")
        notify_contacts(world["acme_request"], "reply", "First reply")
        notify_contacts(second, "status", "in_progress")
        notify_contacts(second, "status", "done")
        run_notices(django_capture_on_commit_callbacks)
        assert len(mail.outbox) == 1
        body = mail.outbox[0].body
        assert "2 updates" in mail.outbox[0].subject
        # Only the latest status of a request is news.
        assert "Status is now Done" in body and "In progress" not in body

    def test_at_most_one_email_per_interval(self, world, smtp, send_now, django_capture_on_commit_callbacks):
        notify_contacts(world["acme_request"], "reply", "One")
        run_notices(django_capture_on_commit_callbacks)
        notify_contacts(world["acme_request"], "reply", "Two")
        run_notices(django_capture_on_commit_callbacks)
        assert len(mail.outbox) == 1
        # Held, not lost: sent once the interval has passed.
        PortalNotice.objects.filter(sent_at__isnull=False).update(sent_at=timezone.now() - timedelta(minutes=16))
        run_notices(django_capture_on_commit_callbacks)
        assert len(mail.outbox) == 2 and "Two" in mail.outbox[1].body

    def test_nothing_for_contacts_who_cannot_sign_in(self, world, smtp, send_now, django_capture_on_commit_callbacks):
        notify_contacts(world["acme_request"], "reply", "Queued before")
        PortalContact.objects.filter(pk=world["ada"].pk).update(is_active=False)
        run_notices(django_capture_on_commit_callbacks)
        assert mail.outbox == [] and not PortalNotice.objects.exists()
        # Nothing is queued for a customer without the portal, or when the workspace portal is off.
        PortalCustomer.objects.filter(customer=world["globex"]).update(enabled=False)
        assert notify_contacts(world["globex_request"], "reply", "x") == 0
        PortalSettings.objects.update(enabled=False)
        assert notify_contacts(world["acme_request"], "reply", "x") == 0

    def test_no_email_without_mail_settings(self, world, send_now, django_capture_on_commit_callbacks):
        notify_contacts(world["acme_request"], "reply", "x")
        with mock.patch("plane.portal.tasks.get_email_configuration", return_value=("",) * 7):
            run_notices(django_capture_on_commit_callbacks)
        assert mail.outbox == [] and not PortalNotice.objects.exists()


@pytest.mark.contract
class TestStatusChanges:
    def move(self, item, project, group):
        item.state = state(project, group)
        item.save()

    def test_a_status_change_is_emailed_once(self, world, project, smtp, send_now, django_capture_on_commit_callbacks):
        record_statuses(world["acme"])
        assert PortalRequestStatus.objects.get(customer_request=world["acme_request"]).status == "received"
        assert check_status_changes([world["acme_request"].id]) == 0
        self.move(world["acme_item"], project, "started")
        assert check_status_changes([world["acme_request"].id]) == 1
        assert check_status_changes([world["acme_request"].id]) == 0
        # A move inside the same group is no news.
        from plane.db.models import State

        State.objects.create(name="Review", group="started", project=project, workspace=project.workspace)
        world["acme_item"].state = State.objects.get(project=project, name="Review")
        world["acme_item"].save()
        assert check_status_changes([world["acme_request"].id]) == 0
        run_notices(django_capture_on_commit_callbacks)
        assert len(mail.outbox) == 1 and "Status is now In progress" in mail.outbox[0].subject

    def test_requests_of_customers_without_the_portal_are_ignored(self, world, project):
        PortalCustomer.objects.filter(customer=world["acme"]).update(enabled=False)
        self.move(world["acme_item"], project, "completed")
        assert check_status_changes([world["acme_request"].id]) == 0
        assert not PortalNotice.objects.exists()

    def test_enabling_a_customer_records_a_baseline(self, world, project, ws_admin):
        PortalCustomer.objects.filter(customer=world["acme"]).update(enabled=False)
        self.move(world["acme_item"], project, "completed")
        ws_admin.patch(f"customers/{world['acme'].id}/portal/", {"enabled": True})
        assert PortalRequestStatus.objects.get(customer_request=world["acme_request"]).status == "done"
        assert check_status_changes([world["acme_request"].id]) == 0

    def test_hook_in_the_activity_task(self, world, project, django_capture_on_commit_callbacks):
        record_statuses(world["acme"])
        self.move(world["acme_item"], project, "completed")
        activity = IssueActivity(
            issue=world["acme_item"], project=project, workspace=project.workspace, field="state", verb="updated"
        )
        unrelated = IssueActivity(
            issue=world["acme_item"], project=project, workspace=project.workspace, field="priority", verb="updated"
        )
        with (
            mock.patch.object(check_portal_statuses, "delay") as delay,
            django_capture_on_commit_callbacks(execute=True),
        ):
            queue_status_checks([unrelated])
            assert delay.call_count == 0
            queue_status_checks([activity])
        delay.assert_called_once_with([str(world["acme_item"].id)])
        check_portal_statuses(*delay.call_args.args)
        notice = PortalNotice.objects.get(contact=world["ada"])
        assert notice.kind == "status" and notice.detail == "done"

    def test_hook_skips_items_without_portal_requests_and_never_raises(
        self, world, project, django_capture_on_commit_callbacks
    ):
        loose = make_issue(project, "No customer")
        activity = IssueActivity(issue=loose, project=project, workspace=project.workspace, field="state")
        with (
            mock.patch.object(check_portal_statuses, "delay") as delay,
            django_capture_on_commit_callbacks(execute=True),
        ):
            queue_status_checks([activity])
            # Something unexpected is logged, never raised into Plane's activity task.
            queue_status_checks([object()])
        assert delay.call_count == 0


@pytest.fixture
def ws_admin(workspace, admin_client):
    class Client:
        def patch(self, suffix, body):
            res = admin_client.patch(f"/api/v1/workspaces/{workspace.slug}/{suffix}", body, format="json")
            assert res.status_code == 200, res.data
            return res

    return Client()


@pytest.mark.contract
def test_cleanup_removes_expired_sessions_and_links(world, portal_client):
    portal_client(world["ada"])
    portal_client(world["gus"])
    issue_login_token(world["ada"])
    old = issue_login_token(world["gus"])
    from plane.portal.auth import digest

    PortalSession.objects.filter(contact=world["gus"]).update(expires_at=timezone.now())
    PortalLoginToken.objects.filter(token_hash=digest(old)).update(expires_at=timezone.now() - timedelta(days=2))
    notice = PortalNotice.objects.create(
        contact=world["ada"], customer_request=world["acme_request"], kind="reply", sent_at=timezone.now()
    )
    PortalNotice.objects.filter(pk=notice.pk).update(sent_at=timezone.now() - timedelta(days=8))
    delete_expired_portal_logins()
    assert list(PortalSession.objects.values_list("contact_id", flat=True)) == [world["ada"].id]
    assert not PortalLoginToken.objects.filter(token_hash=digest(old)).exists()
    assert not PortalNotice.objects.exists()
