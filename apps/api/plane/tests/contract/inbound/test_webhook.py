# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""/api/v1/inbound/email/<channel>/: the channel token, and the generic, Postmark and Mailgun shapes."""

import base64
import hashlib
import hmac
import time
from uuid import uuid4

import pytest
from django.core.files.uploadedfile import SimpleUploadedFile
from rest_framework.test import APIClient

from plane.db.models import FileAsset, IntakeIssue, IssueComment
from plane.inbound.models import ChannelKind, ChannelStatus, InboundMessage, MessageResult

from .conftest import email_bytes

SIGNING_KEY = "key-mailgun-test"


def url(channel, token=None):
    base = f"/api/v1/inbound/email/{channel.id}/"
    return base + f"{token}/" if token else base


@pytest.fixture
def anon():
    return APIClient()


def generic(**extra):
    return {
        "from": {"email": "ann@acme.test", "name": "Ann"},
        "subject": "Cannot log in",
        "text": "Password reset link is broken.",
        "message_id": f"<{uuid4().hex}@acme.test>",
        **extra,
    }


@pytest.mark.contract
class TestAuth:
    def test_token_in_path(self, anon, make_channel):
        channel = make_channel()
        res = anon.post(url(channel, channel.token), generic(), format="json")
        assert res.status_code == 200, res.data
        assert res.data["result"] == MessageResult.CREATED and res.data["work_item_id"]

    def test_token_in_header_and_bearer(self, anon, make_channel):
        channel = make_channel()
        assert anon.post(url(channel), generic(), format="json", HTTP_X_INBOUND_TOKEN=channel.token).status_code == 200
        res = anon.post(url(channel), generic(), format="json", HTTP_AUTHORIZATION=f"Bearer {channel.token}")
        assert res.status_code == 200

    @pytest.mark.parametrize("token", [None, "inb_wrong", ""])
    def test_wrong_or_missing_token(self, anon, make_channel, token):
        channel = make_channel()
        res = anon.post(url(channel, token) if token else url(channel), generic(), format="json")
        assert res.status_code == 401 and res.data["code"] == "BAD_TOKEN"
        assert not InboundMessage.objects.exists()

    def test_unknown_channel_looks_like_wrong_token(self, anon, make_channel):
        channel = make_channel()
        res = anon.post(f"/api/v1/inbound/email/{uuid4()}/{channel.token}/", generic(), format="json")
        assert res.status_code == 401 and res.data["code"] == "BAD_TOKEN"

    def test_token_of_another_channel(self, anon, make_channel):
        one, two = make_channel(), make_channel()
        assert anon.post(url(one, two.token), generic(), format="json").status_code == 401

    def test_non_webhook_channel(self, anon, make_channel):
        form = make_channel(ChannelKind.FORM)
        assert anon.post(url(form, "x"), generic(), format="json").status_code == 401

    def test_rotated_token_stops_working(self, anon, make_channel):
        from plane.inbound import channels

        channel = make_channel()
        old = channel.token
        _, new = channels.rotate(channel)
        assert anon.post(url(channel, old), generic(), format="json").status_code == 401
        assert anon.post(url(channel, new["token"]), generic(), format="json").status_code == 200

    def test_disabled_channel_and_intake_off(self, anon, make_channel, project):
        channel = make_channel()
        channel.is_enabled = False
        channel.save()
        res = anon.post(url(channel, channel.token), generic(), format="json")
        assert res.status_code == 409 and res.data["code"] == "CHANNEL_DISABLED"
        channel.is_enabled = True
        channel.save()
        project.intake_view = False
        project.save()
        res = anon.post(url(channel, channel.token), generic(), format="json")
        assert res.status_code == 409 and res.data["code"] == "INTAKE_DISABLED"

    def test_oversized_body_refused_early(self, anon, make_channel):
        channel = make_channel(max_message_bytes=1024)
        res = anon.post(url(channel, channel.token), generic(text="x" * 200_000), format="json")
        assert res.status_code == 413


@pytest.mark.contract
class TestGeneric:
    def test_fields_and_attachment(self, anon, make_channel):
        channel = make_channel()
        res = anon.post(
            url(channel, channel.token),
            generic(
                html="<p>Reset <a href='https://acme.test/x'>link</a></p>",
                attachments=[
                    {
                        "filename": "log.txt",
                        "content_type": "text/plain",
                        "content": base64.b64encode(b"trace").decode(),
                    }
                ],
            ),
            format="json",
        )
        assert res.status_code == 200, res.data
        issue = IntakeIssue.objects.get(issue_id=res.data["work_item_id"]).issue
        assert issue.name == "Cannot log in" and 'href="https://acme.test/x"' in issue.description_html
        assert FileAsset.objects.filter(issue=issue).count() == 1
        channel.refresh_from_db()
        assert channel.status == ChannelStatus.OK and channel.last_success_at

    def test_raw_message(self, anon, make_channel):
        channel = make_channel()
        raw = email_bytes(subject="Raw one")
        res = anon.post(url(channel, channel.token), {"raw": raw.decode()}, format="json")
        assert res.status_code == 200 and IntakeIssue.objects.get().issue.name == "Raw one"
        res = anon.post(
            url(channel, channel.token),
            {"raw": base64.b64encode(email_bytes(subject="B64")).decode(), "raw_encoding": "base64"},
            format="json",
        )
        assert res.status_code == 200 and IntakeIssue.objects.filter(issue__name="B64").exists()

    def test_duplicate_and_threading(self, anon, make_channel):
        channel = make_channel()
        body = generic(message_id="<one@acme.test>")
        first = anon.post(url(channel, channel.token), body, format="json")
        again = anon.post(url(channel, channel.token), body, format="json")
        assert again.status_code == 200 and again.data["duplicate"] is True
        reply = anon.post(
            url(channel, channel.token),
            generic(text="Any news?", in_reply_to="<one@acme.test>", headers={"References": "<one@acme.test>"}),
            format="json",
        )
        assert reply.data["result"] == MessageResult.COMMENTED
        assert reply.data["work_item_id"] == first.data["work_item_id"]
        assert IssueComment.objects.filter(issue_id=first.data["work_item_id"]).count() == 1

    def test_auto_reply_header(self, anon, make_channel):
        channel = make_channel()
        res = anon.post(
            url(channel, channel.token),
            generic(headers=[{"name": "Auto-Submitted", "value": "auto-replied"}]),
            format="json",
        )
        assert res.status_code == 200 and res.data["result"] == MessageResult.AUTO_REPLY

    @pytest.mark.parametrize(
        "body",
        [
            ["not", "an", "object"],
            {"raw": 12},
            {"from": "a@b.c", "attachments": ["x"]},
            {"from": "a@b.c", "attachments": [{"content": "!!!not-base64"}]},
        ],
    )
    def test_bad_payloads(self, anon, make_channel, body):
        channel = make_channel()
        res = anon.post(url(channel, channel.token), body, format="json")
        assert res.status_code == 400, res.data

    def test_header_injection_is_harmless(self, anon, make_channel):
        channel = make_channel()
        res = anon.post(url(channel, channel.token), generic(subject="Hi\r\nBcc: victim@example.com"), format="json")
        assert res.status_code == 200
        assert IntakeIssue.objects.get().issue.name == "Hi Bcc: victim@example.com"


POSTMARK = {
    "FromName": "Postmarkapp Support",
    "MessageStream": "inbound",
    "From": "support@postmarkapp.com",
    "FromFull": {"Email": "support@postmarkapp.com", "Name": "Postmarkapp Support", "MailboxHash": ""},
    "To": '"Firstname Lastname" <yourhash+SampleHash@inbound.postmarkapp.com>',
    "Subject": "Test subject",
    "MessageID": "73e6d360-66eb-11e1-8e72-a8904824019b",
    "Date": "Fri, 1 Aug 2014 16:45:32 -04:00",
    "TextBody": "This is a test text body.",
    "HtmlBody": "<html><body><p>This is a test html body.</p></body></html>",
    "StrippedTextReply": "This is the reply text",
    "Tag": "TestTag",
    "Headers": [
        {"Name": "X-Header-Test", "Value": ""},
        {"Name": "Message-ID", "Value": "<CAFb6vN9Lmr@mail.gmail.com>"},
    ],
    "Attachments": [
        {
            "Name": "test.txt",
            "Content": base64.b64encode(b"This is attachment contents, base-64 encoded.").decode(),
            "ContentType": "text/plain",
            "ContentLength": 45,
        }
    ],
}


@pytest.mark.contract
class TestPostmark:
    def test_sample_payload(self, anon, make_channel):
        channel = make_channel(webhook_format="postmark")
        res = anon.post(url(channel, channel.token), POSTMARK, format="json")
        assert res.status_code == 200, res.data
        row = InboundMessage.objects.get()
        assert row.message_id == "cafb6vn9lmr@mail.gmail.com" and row.sender_email == "support@postmarkapp.com"
        issue = row.issue
        assert issue.name == "Test subject" and "This is a test html body." in issue.description_html
        assert FileAsset.objects.get(issue=issue).attributes["name"] == "test.txt"

    def test_falls_back_to_postmark_id(self, anon, make_channel):
        channel = make_channel(webhook_format="postmark")
        body = {**POSTMARK, "Headers": []}
        anon.post(url(channel, channel.token), body, format="json")
        assert InboundMessage.objects.get().message_id == "73e6d360-66eb-11e1-8e72-a8904824019b@postmark.inbound"

    def test_form_post_refused(self, anon, make_channel):
        channel = make_channel(webhook_format="postmark")
        res = anon.post(url(channel, channel.token), {"Subject": "x"})
        assert res.status_code == 400 and res.data["code"] == "NOT_JSON"


def mailgun_fields(timestamp=None, token=None, key=SIGNING_KEY, **extra):
    timestamp = str(timestamp or int(time.time()))
    token = token or uuid4().hex
    signature = hmac.new(key.encode(), f"{timestamp}{token}".encode(), hashlib.sha256).hexdigest()
    return {
        "from": "Bob <bob@acme.test>",
        "sender": "bob@acme.test",
        "subject": "Mailgun says hi",
        "body-plain": "Plain body",
        "body-html": "<p>Html body</p>",
        "Message-Id": f"<{uuid4().hex}@mg.acme.test>",
        "message-headers": '[["Received", "by x"], ["Precedence", "normal"]]',
        "timestamp": timestamp,
        "token": token,
        "signature": signature,
        **extra,
    }


@pytest.mark.contract
class TestMailgun:
    @pytest.fixture
    def channel(self, make_channel):
        return make_channel(webhook_format="mailgun", mailgun_signing_key=SIGNING_KEY)

    def test_signed_multipart_with_attachment(self, anon, channel):
        fields = mailgun_fields(
            **{"attachment-1": SimpleUploadedFile("a.pdf", b"%PDF-1.4", content_type="application/pdf")}
        )
        res = anon.post(url(channel, channel.token), fields, format="multipart")
        assert res.status_code == 200, res.data
        issue = InboundMessage.objects.get().issue
        assert issue.name == "Mailgun says hi" and "Html body" in issue.description_html
        assert FileAsset.objects.get(issue=issue).attributes["type"] == "application/pdf"

    def test_bad_signature(self, anon, channel):
        res = anon.post(url(channel, channel.token), mailgun_fields(key="wrong-key"), format="multipart")
        assert res.status_code == 401 and res.data["code"] == "BAD_SIGNATURE"
        assert not InboundMessage.objects.exists()

    def test_missing_signature(self, anon, channel):
        fields = mailgun_fields()
        del fields["signature"]
        assert anon.post(url(channel, channel.token), fields, format="multipart").status_code == 401

    def test_stale_signature(self, anon, channel):
        res = anon.post(
            url(channel, channel.token), mailgun_fields(timestamp=int(time.time()) - 3600), format="multipart"
        )
        assert res.status_code == 401

    def test_replayed_signature(self, anon, channel):
        fields = mailgun_fields()
        assert anon.post(url(channel, channel.token), fields, format="multipart").status_code == 200
        res = anon.post(url(channel, channel.token), {**fields, "Message-Id": "<other@x>"}, format="multipart")
        assert res.status_code == 401

    def test_signature_needs_the_token_too(self, anon, channel):
        assert anon.post(url(channel, "inb_wrong"), mailgun_fields(), format="multipart").status_code == 401

    def test_without_signing_key_token_is_enough(self, anon, make_channel):
        channel = make_channel(webhook_format="mailgun")
        fields = mailgun_fields()
        del fields["signature"]
        assert anon.post(url(channel, channel.token), fields, format="multipart").status_code == 200

    def test_mime_route(self, anon, channel):
        raw = email_bytes(subject="From a MIME route").decode()
        res = anon.post(url(channel, channel.token), mailgun_fields(**{"body-mime": raw}), format="multipart")
        assert res.status_code == 200 and InboundMessage.objects.get().subject == "From a MIME route"
