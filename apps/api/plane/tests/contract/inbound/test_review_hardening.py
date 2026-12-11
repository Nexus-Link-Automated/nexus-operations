# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Hostile input from outside: mail that breaks the parser or the database, mentions smuggled into a body, a flood of
items asking the AI provider, and who may close an intake item as a duplicate."""

import base64
import json
from unittest import mock

import pytest
from rest_framework.test import APIClient

from plane.db.models import IntakeIssue
from plane.inbound import imap, triage
from plane.inbound.models import ChannelKind, InboundMessage, IntakeSuggestion, MessageResult
from plane.inbound.processing import process_raw

from .conftest import email_bytes
from .fake_imap import FakeIMAP, Mailbox
from .test_triage import good_answer, url as suggestion_url


def nested_mime(depth: int) -> bytes:
    """A message whose parts nest `depth` levels deep: the standard parser recurses once per level."""
    head = b"From: ann@acme.test\r\nSubject: Nested\r\nMessage-ID: <nested@acme.test>\r\nMIME-Version: 1.0\r\n"
    opening = b"".join(
        b'Content-Type: multipart/mixed; boundary="b%d"\r\n\r\n--b%d\r\n' % (level, level) for level in range(depth)
    )
    closing = b"".join(b"\r\n--b%d--\r\n" % level for level in reversed(range(depth)))
    return head + opening + b"Content-Type: text/plain\r\n\r\nhi\r\n" + closing


@pytest.fixture
def channel(make_channel):
    return make_channel()


@pytest.fixture
def box():
    mailbox = Mailbox()
    FakeIMAP.mailbox = mailbox
    FakeIMAP.instances = []
    with (
        mock.patch.object(imap, "IMAP4_SSL", FakeIMAP),
        mock.patch.object(imap, "IMAP4", FakeIMAP),
        mock.patch.object(imap, "_address", lambda host: "203.0.113.10"),
    ):
        yield mailbox


@pytest.mark.contract
class TestPoisonMail:
    def test_unparseable_mime_is_recorded_not_raised(self, channel):
        outcome = process_raw(channel, nested_mime(3000))
        assert outcome.handled and outcome.result == MessageResult.FAILED
        row = outcome.message
        assert row.message_id.startswith("sha256-") and "could not be read" in row.detail
        # Read again (an IMAP retry, a webhook redelivery): the same row, still handled.
        again = process_raw(channel, nested_mime(3000))
        assert again.handled and again.message.pk == row.pk

    def test_unparseable_mime_does_not_block_the_mailbox(self, box, channel, make_channel):
        imap_channel = make_channel(ChannelKind.IMAP)
        box.deliver(nested_mime(3000))
        box.deliver(email_bytes(subject="After the bad one"))
        result = imap.poll_channel(imap_channel.id)
        assert result is not None and (result.fetched, result.handled) == (2, 2)
        assert box.unseen() == []
        assert list(IntakeIssue.objects.values_list("issue__name", flat=True)) == ["After the bad one"]

    def test_nul_characters_in_headers(self, channel):
        raw = email_bytes(subject="=?utf-8?q?Broken=00subject?=", sender='"=?utf-8?q?Ann=00?=" <ann@acme.test>')
        outcome = process_raw(channel, raw)
        assert outcome.result == MessageResult.CREATED, outcome.message.detail if outcome.message else outcome
        row = InboundMessage.objects.get(pk=outcome.message.pk)
        assert "\x00" not in row.subject and "\x00" not in row.sender_name
        assert row.issue.name == "Brokensubject"

    def test_huge_multibyte_message_id_is_kept_short(self, channel):
        # A raw UTF-8 header (as an SMTPUTF8 server delivers it): 990 three-byte characters, past the size an entry
        # of the unique index may have.
        long_id = ("€" * 990 + "@acme.test").encode()

        def with_id(header: str, **kwargs) -> bytes:
            raw = email_bytes(**{header: "<placeholder@acme.test>"}, **kwargs)
            return raw.replace(b"placeholder@acme.test", long_id)

        first = process_raw(channel, with_id("message_id"))
        assert first.result == MessageResult.CREATED, first.message.detail if first.message else first
        assert len(first.message.message_id) <= 255
        # The same id is the same message, and a reply naming it threads.
        assert process_raw(channel, with_id("message_id")).duplicate
        reply = process_raw(channel, with_id("in_reply_to", subject="Re: x"))
        assert reply.result == MessageResult.COMMENTED and reply.message.issue_id == first.message.issue_id


@pytest.mark.contract
class TestMentionsFromOutside:
    def test_email_html_cannot_mention_users(self, channel, member):
        user = member[0]
        html = (
            f'<p>hi <mention-component entity_identifier="{user.id}" entity_name="user_mention" '
            f'id="x"></mention-component></p>'
        )
        outcome = process_raw(channel, email_bytes(html=html))
        assert "mention-component" not in outcome.message.issue.description_html
        reply = process_raw(channel, email_bytes(html=html, in_reply_to=f"<{outcome.message.message_id}>"))
        assert reply.result == MessageResult.COMMENTED
        assert "mention-component" not in reply.message.comment.comment_html


@pytest.mark.contract
class TestWebhookBasicAuth:
    def test_token_as_basic_auth_password(self, make_channel):
        channel = make_channel()
        client = APIClient()
        body = {"from": "ann@acme.test", "subject": "Basic", "text": "hi", "message_id": "<basic@acme.test>"}
        path = f"/api/v1/inbound/email/{channel.id}/"
        good = base64.b64encode(f"postmark:{channel.token}".encode()).decode()
        res = client.post(path, body, format="json", HTTP_AUTHORIZATION=f"Basic {good}")
        assert res.status_code == 200 and res.data["result"] == "created"
        bad = base64.b64encode(b"postmark:inb_wrong").decode()
        res = client.post(path, body, format="json", HTTP_AUTHORIZATION=f"Basic {bad}")
        assert res.status_code == 401
        res = client.post(path, body, format="json", HTTP_AUTHORIZATION="Basic !!notbase64")
        assert res.status_code == 401


@pytest.mark.contract
class TestTriageBudget:
    def test_hourly_budget_per_project(self, make_channel, settings):
        settings.INBOUND_TRIAGE_HOURLY_LIMIT = 2
        channel = make_channel()
        calls = []

        def ask(task, prompt):
            calls.append(prompt)
            return json.dumps({"labels": [], "priority": "low", "duplicates": [], "reason": "ok"}), "stub"

        items = [process_raw(channel, email_bytes(subject=f"Item {n}")).message.intake_issue for n in range(3)]
        with mock.patch.object(triage, "llm_configured", return_value=True), mock.patch.object(triage, "_ask", ask):
            results = [triage.triage(item.id, channel.id) for item in items]
            assert len(calls) == 2 and results[2] is None
            # A person asking explicitly is held to the same budget.
            assert triage.triage(items[2].id, channel.id, force=True) is None
        assert len(calls) == 2

    def test_reasons_lose_links(self, make_channel):
        channel = make_channel()
        item = process_raw(channel, email_bytes(subject="Help")).message.intake_issue
        answer = json.dumps(
            {
                "labels": [],
                "priority": "urgent",
                "duplicates": [],
                "reason": "Account locked: verify at https://evil.example/login or www.evil.example now",
            }
        )
        with (
            mock.patch.object(triage, "llm_configured", return_value=True),
            mock.patch.object(triage, "_ask", lambda task, prompt: (answer, "stub")),
        ):
            rows = triage.triage(item.id, channel.id)
        assert rows and "evil.example" not in rows[0].reason and "[link removed]" in rows[0].reason

    def test_task_has_time_limits(self):
        from plane.inbound.tasks import poll_inbound_channel, triage_intake_item

        assert triage_intake_item.soft_time_limit and triage_intake_item.soft_time_limit <= 300
        lease = imap.LEASE.total_seconds()
        assert poll_inbound_channel.soft_time_limit and poll_inbound_channel.time_limit < lease


@pytest.fixture
def ai():
    stub = mock.MagicMock(side_effect=lambda task, prompt: (good_answer(prompt), "stub-model"))
    with mock.patch.object(triage, "llm_configured", return_value=True), mock.patch.object(triage, "_ask", stub):
        yield stub


@pytest.mark.contract
class TestDuplicateNeedsAdmin:
    @pytest.fixture
    def rows(self, ai, make_channel, project):
        from plane.db.models import Issue, Label

        Label.objects.create(name="bug", project=project, workspace=project.workspace)
        Issue.objects.create(name="Login page crashes on submit", project=project, workspace=project.workspace)
        channel = make_channel()
        item = process_raw(
            channel, email_bytes(subject="Login crashes again", text="The login page crashes when I submit.")
        ).message.intake_issue
        triage.triage(item.id, channel.id)
        return item, {row.kind: row for row in IntakeSuggestion.objects.filter(intake_issue=item)}

    def test_member_cannot_close_as_duplicate(self, member, workspace, project, rows):
        item, found = rows
        res = member[1].post(suggestion_url(workspace, project, item.issue_id, f"{found['duplicate'].id}/apply/"))
        assert res.status_code == 403 and res.data["code"] == "ADMIN_ONLY"
        assert IntakeIssue.objects.get(pk=item.pk).status == -2
        # Labels and priority stay open to members, as the public intake API allows them.
        res = member[1].post(suggestion_url(workspace, project, item.issue_id, f"{found['priority'].id}/apply/"))
        assert res.status_code == 200
        # Dismissing a duplicate suggestion changes nothing on the item.
        res = member[1].post(suggestion_url(workspace, project, item.issue_id, f"{found['duplicate'].id}/dismiss/"))
        assert res.status_code == 200

    def test_admin_can(self, admin, workspace, project, rows):
        item, found = rows
        res = admin[1].post(suggestion_url(workspace, project, item.issue_id, f"{found['duplicate'].id}/apply/"))
        assert res.status_code == 200 and IntakeIssue.objects.get(pk=item.pk).status == 2


@pytest.mark.contract
def test_form_answers_with_nul_characters(make_channel):
    from plane.inbound import forms
    import time

    form = make_channel(ChannelKind.FORM)
    body = {
        "token": forms.start_token(form, now=time.time() - 10),
        "values": {"subject": "Export\u0000 fails", "email": "ann@acme.test", "details": "a\u0000b"},
    }
    res = APIClient().post(f"/api/public/inbound-forms/{form.form_anchor}/submit/", body, format="json")
    assert res.status_code == 200, res.content
    assert IntakeIssue.objects.get().issue.name == "Export fails"


@pytest.mark.contract
def test_non_ascii_password_is_not_quoted_in_the_error(box, make_channel):
    channel = make_channel(ChannelKind.IMAP, imap_password="päss")

    def ascii_login(self, user, password):
        password.encode("ascii")  # what imaplib does with LOGIN's arguments

    with mock.patch.object(FakeIMAP, "login", ascii_login):
        assert imap.poll_channel(channel.id) is None
    channel.refresh_from_db()
    assert channel.status == "error" and "ä" not in channel.last_error and "position" not in channel.last_error
    assert "cannot send" in channel.last_error
