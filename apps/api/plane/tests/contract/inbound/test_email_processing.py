# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""One email through the pipeline: intake item, dedupe, threading, attachments, auto-replies, limits, customers."""

from unittest import mock

import pytest

from plane.db.models import FileAsset, IntakeIssue, Issue, IssueComment
from plane.inbound import processing
from plane.inbound.bot import BOT_TYPE
from plane.inbound.models import CustomerMatch, InboundMessage, MessageResult
from plane.inbound.processing import MAX_ATTEMPTS, process_raw
from plane.nexus.models import Customer, CustomerRequest, CustomerWorkItem

from .conftest import email_bytes

PNG = b"\x89PNG\r\n\x1a\n" + b"0" * 100


@pytest.fixture
def channel(make_channel):
    return make_channel()


@pytest.mark.contract
class TestNewItem:
    def test_creates_intake_item_through_plane_path(self, channel, project, tasks, commit):
        with commit():
            outcome = process_raw(
                channel,
                email_bytes(
                    html="<p>It <b>started</b> smoking<script>alert(1)</script><img src='https://t.example/p.gif'></p>"
                ),
            )
        assert outcome.result == MessageResult.CREATED and outcome.handled
        row = outcome.message
        intake = IntakeIssue.objects.get(pk=row.intake_issue_id)
        issue = intake.issue
        assert issue.name == "Printer is on fire" and issue.state.group == "triage"
        assert intake.source == "EMAIL" and intake.source_email == "ann@acme.test"
        assert "<b>started</b>" in issue.description_html
        assert "script" not in issue.description_html and "<img" not in issue.description_html
        assert "Ann Customer &lt;ann@acme.test&gt;" in issue.description_html
        assert issue.created_by.is_bot and issue.created_by.bot_type == BOT_TYPE
        assert tasks.activity_types() == ["issue.activity.created"]
        call = tasks.issue_activity.delay.call_args.kwargs
        assert call["intake"] == str(intake.id) and call["notification"] is True
        tasks.description_version.delay.assert_called_once()
        tasks.triage.delay.assert_called_once_with(str(intake.id), str(channel.id))

    def test_plain_text_is_escaped(self, channel):
        outcome = process_raw(channel, email_bytes(text="<b>not bold</b>\n\nsecond para"))
        html = outcome.message.issue.description_html
        assert "&lt;b&gt;not bold&lt;/b&gt;" in html and "<p>second para</p>" in html

    def test_no_subject(self, channel):
        outcome = process_raw(channel, email_bytes(subject=""))
        assert outcome.message.issue.name == "Email from ann@acme.test"

    def test_nothing_queued_before_commit(self, channel, tasks):
        process_raw(channel, email_bytes())
        assert not tasks.issue_activity.delay.called and not tasks.triage.delay.called

    def test_no_triage_when_channel_says_so(self, channel, tasks, commit):
        channel.ai_triage = False
        channel.save()
        with commit():
            process_raw(channel, email_bytes())
        assert not tasks.triage.delay.called


@pytest.mark.contract
class TestDedupe:
    def test_same_message_id_twice(self, channel):
        raw = email_bytes(message_id="<same@acme.test>")
        first = process_raw(channel, raw)
        second = process_raw(channel, raw)
        assert first.result == MessageResult.CREATED and second.duplicate and second.handled
        assert IntakeIssue.objects.count() == 1 and InboundMessage.objects.count() == 1

    def test_same_message_on_two_channels_of_a_project(self, channel, make_channel):
        raw = email_bytes(message_id="<same@acme.test>")
        process_raw(channel, raw)
        assert process_raw(make_channel(), raw).duplicate

    def test_no_message_id_dedupes_on_content(self, channel):
        raw = email_bytes().replace(b"Message-ID:", b"X-Old-ID:")
        assert process_raw(channel, raw).result == MessageResult.CREATED
        assert process_raw(channel, raw).duplicate

    def test_failed_message_is_retried_then_given_up(self, channel):
        raw = email_bytes(message_id="<poison@acme.test>")
        with mock.patch.object(processing, "create_intake_item", side_effect=RuntimeError("boom")):
            outcomes = [process_raw(channel, raw) for _ in range(MAX_ATTEMPTS)]
        assert [o.handled for o in outcomes] == [False] * (MAX_ATTEMPTS - 1) + [True]
        row = InboundMessage.objects.get(message_id="poison@acme.test")
        assert row.result == MessageResult.FAILED and row.attempts == MAX_ATTEMPTS and "boom" in row.detail
        assert not Issue.all_objects.filter(name="Printer is on fire").exists()
        assert process_raw(channel, raw).duplicate

    def test_failure_then_success(self, channel, storage):
        raw = email_bytes(message_id="<flaky@acme.test>", attachments=[("a.png", "image/png", PNG)])
        with mock.patch.object(processing, "create_intake_item", side_effect=RuntimeError("db down")):
            assert not process_raw(channel, raw).handled
        # The upload of the failed attempt was removed again.
        assert storage.objects == {}
        outcome = process_raw(channel, raw)
        assert outcome.result == MessageResult.CREATED and outcome.message.attempts == 2
        assert len(storage.objects) == 1


@pytest.mark.contract
class TestThreading:
    def test_reply_by_in_reply_to_becomes_comment(self, channel, tasks, commit):
        first = process_raw(channel, email_bytes(message_id="<orig@acme.test>"))
        with commit():
            reply = process_raw(
                channel, email_bytes(subject="Re: Printer", text="Still burning", in_reply_to="<orig@acme.test>")
            )
        assert reply.result == MessageResult.COMMENTED and reply.message.issue_id == first.message.issue_id
        comment = IssueComment.objects.get(pk=reply.message.comment_id)
        assert "Still burning" in comment.comment_html and comment.actor.is_bot
        assert IntakeIssue.objects.count() == 1
        assert "comment.activity.created" in tasks.activity_types()
        tasks.model_activity.delay.assert_called_once()

    def test_reply_to_a_reply_by_references(self, channel):
        first = process_raw(channel, email_bytes(message_id="<orig@acme.test>"))
        process_raw(channel, email_bytes(message_id="<r1@acme.test>", in_reply_to="<orig@acme.test>"))
        third = process_raw(channel, email_bytes(references="<unknown@x> <r1@acme.test>"))
        assert third.result == MessageResult.COMMENTED and third.message.issue_id == first.message.issue_id

    def test_subject_token_from_known_sender(self, channel, project):
        first = process_raw(channel, email_bytes())
        seq = first.message.issue.sequence_id
        reply = process_raw(channel, email_bytes(subject=f"More info [SUP-{seq}]"))
        assert reply.result == MessageResult.COMMENTED

    def test_subject_token_from_project_member(self, channel, project, member):
        issue = Issue.objects.create(name="Known bug", project=project, workspace=project.workspace)
        reply = process_raw(channel, email_bytes(subject=f"[sup-{issue.sequence_id}] logs", sender=member[0].email))
        assert reply.result == MessageResult.COMMENTED and reply.message.issue_id == issue.id

    def test_subject_token_from_stranger_opens_new_item(self, channel, project):
        issue = Issue.objects.create(name="Internal", project=project, workspace=project.workspace)
        outcome = process_raw(channel, email_bytes(subject=f"[SUP-{issue.sequence_id}] spam", sender="x@evil.test"))
        assert outcome.result == MessageResult.CREATED and outcome.message.issue_id != issue.id

    def test_reply_to_deleted_item_opens_new_item(self, channel):
        first = process_raw(channel, email_bytes(message_id="<orig@acme.test>"))
        first.message.issue.delete()
        reply = process_raw(channel, email_bytes(in_reply_to="<orig@acme.test>"))
        assert reply.result == MessageResult.CREATED


@pytest.mark.contract
class TestAttachments:
    def test_allowed_attachments_stored(self, channel, storage, tasks, commit):
        with commit():
            outcome = process_raw(
                channel,
                email_bytes(attachments=[("shot.png", "image/png", PNG), ("../../etc/passwd", "text/plain", b"x")]),
            )
        assets = FileAsset.objects.filter(issue_id=outcome.message.issue_id).order_by("created_at")
        assert [a.attributes["name"] for a in assets] == ["shot.png", "passwd"]
        assert all(a.is_uploaded and a.entity_type == "ISSUE_ATTACHMENT" for a in assets)
        assert all(key.startswith(str(channel.workspace_id)) and ".." not in key for key in storage.objects)
        assert tasks.activity_types().count("attachment.activity.created") == 2

    def test_disallowed_type_and_size_noted(self, channel, storage, settings):
        settings.FILE_SIZE_LIMIT = 50
        outcome = process_raw(
            channel,
            email_bytes(
                attachments=[
                    ("evil.exe", "application/x-msdownload", b"MZ" * 10),
                    ("big.png", "image/png", PNG),
                    ("ok.txt", "text/plain", b"small"),
                ]
            ),
        )
        html = outcome.message.issue.description_html
        assert "evil.exe: file type application/x-msdownload is not allowed" in html
        assert "big.png: larger than" in html
        assert FileAsset.objects.filter(issue_id=outcome.message.issue_id).count() == 1

    def test_too_many_attachments(self, channel):
        files = [(f"f{n}.txt", "text/plain", b"x") for n in range(12)]
        outcome = process_raw(channel, email_bytes(attachments=files))
        assert FileAsset.objects.filter(issue_id=outcome.message.issue_id).count() == 10
        assert "more than 10 attachments" in outcome.message.issue.description_html

    def test_storage_failure_noted(self, channel, storage):
        storage.fail = True
        outcome = process_raw(channel, email_bytes(attachments=[("a.png", "image/png", PNG)]))
        assert "could not be stored" in outcome.message.issue.description_html

    def test_reply_attachments_go_to_thread(self, channel):
        first = process_raw(channel, email_bytes(message_id="<orig@acme.test>"))
        process_raw(channel, email_bytes(in_reply_to="<orig@acme.test>", attachments=[("a.png", "image/png", PNG)]))
        assert FileAsset.objects.filter(issue_id=first.message.issue_id).count() == 1


@pytest.mark.contract
class TestIgnored:
    @pytest.mark.parametrize(
        "headers",
        [
            {"Auto-Submitted": "auto-replied"},
            {"Precedence": "bulk"},
            {"Precedence": "auto_reply"},
            {"X-Autoreply": "yes"},
        ],
    )
    def test_auto_replies(self, channel, headers):
        outcome = process_raw(channel, email_bytes(headers=headers))
        assert outcome.result == MessageResult.AUTO_REPLY and outcome.handled
        assert not IntakeIssue.objects.exists()

    def test_auto_submitted_no_is_a_person(self, channel):
        assert process_raw(channel, email_bytes(headers={"Auto-Submitted": "no"})).result == MessageResult.CREATED

    def test_too_large(self, channel):
        channel.max_message_bytes = 2000
        channel.save()
        outcome = process_raw(channel, email_bytes(text="x" * 5000))
        assert outcome.result == MessageResult.TOO_LARGE and outcome.handled
        assert outcome.message.sender_email == "ann@acme.test"
        assert not IntakeIssue.objects.exists()

    def test_no_sender(self, channel):
        outcome = process_raw(channel, email_bytes(sender="undisclosed-recipients:;"))
        assert outcome.result == MessageResult.NO_SENDER

    def test_sender_rate_limit(self, channel):
        channel.sender_hourly_limit = 2
        channel.save()
        results = [process_raw(channel, email_bytes()).result for _ in range(3)]
        assert results == [MessageResult.CREATED, MessageResult.CREATED, MessageResult.RATE_LIMITED]
        assert process_raw(channel, email_bytes(sender="bob@acme.test")).result == MessageResult.CREATED

    def test_never_sends_mail(self, channel, mailoutbox):
        process_raw(channel, email_bytes())
        process_raw(channel, email_bytes(headers={"Auto-Submitted": "auto-replied"}))
        assert mailoutbox == []


@pytest.fixture
def customer(workspace):
    def make(name, email=None, website_url=None):
        return Customer.objects.create(workspace=workspace, name=name, email=email, website_url=website_url)

    return make


@pytest.mark.contract
class TestCustomers:
    def test_exact_email(self, channel, customer):
        acme = customer("Acme", email="ann@acme.test")
        customer("Acme too", website_url="https://acme.test")  # the exact address wins over the domain
        outcome = process_raw(channel, email_bytes())
        row = outcome.message
        assert row.customer_id == acme.id and row.customer_match == CustomerMatch.EMAIL
        request = CustomerRequest.objects.get(pk=row.customer_request_id)
        assert request.name == "Printer is on fire"
        link = CustomerWorkItem.objects.get(customer_request=request)
        assert link.issue_id == row.issue_id and link.customer_id == acme.id

    def test_domain_from_email(self, channel, customer):
        acme = customer("Acme", email="billing@ACME.test")
        assert process_raw(channel, email_bytes()).message.customer_id == acme.id

    def test_domain_from_website(self, channel, customer):
        acme = customer("Acme", website_url="https://www.acme.test/about")
        row = process_raw(channel, email_bytes()).message
        assert row.customer_id == acme.id and row.customer_match == CustomerMatch.DOMAIN

    def test_subdomain_does_not_match(self, channel, customer):
        customer("Acme", website_url="https://shop.acme.test")
        customer("Notacme", website_url="https://notacme.test")
        assert process_raw(channel, email_bytes()).message.customer_match == CustomerMatch.NONE

    def test_ambiguous_domain(self, channel, customer):
        customer("Acme EU", website_url="acme.test")
        customer("Acme US", email="us@acme.test")
        row = process_raw(channel, email_bytes()).message
        assert row.customer_id is None and row.customer_match == CustomerMatch.AMBIGUOUS
        assert not CustomerRequest.objects.exists()

    def test_no_match_and_public_domains(self, channel, customer):
        customer("Gmail user", email="someone@gmail.com")
        row = process_raw(channel, email_bytes(sender="stranger@gmail.com")).message
        assert row.customer_id is None and row.customer_match == CustomerMatch.NONE

    def test_archived_and_other_workspace_customers_ignored(self, channel, customer, other_workspace):
        from django.utils import timezone

        customer("Old", email="ann@acme.test").__class__.objects.filter(name="Old").update(archived_at=timezone.now())
        Customer.objects.create(workspace=other_workspace["workspace"], name="Elsewhere", email="ann@acme.test")
        assert process_raw(channel, email_bytes()).message.customer_id is None

    def test_matching_off(self, channel, customer):
        customer("Acme", email="ann@acme.test")
        channel.match_customers = False
        channel.save()
        assert process_raw(channel, email_bytes()).message.customer_id is None

    def test_reply_opens_no_second_request(self, channel, customer):
        customer("Acme", email="ann@acme.test")
        process_raw(channel, email_bytes(message_id="<orig@acme.test>"))
        process_raw(channel, email_bytes(in_reply_to="<orig@acme.test>"))
        assert CustomerRequest.objects.count() == 1
