# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""IMAP polling against a faithful fake of the imaplib calls used: reading, marking, moving, scheduling, backoff."""

import os
from datetime import timedelta
from unittest import mock

import pytest
from django.utils import timezone

from plane.db.models import IntakeIssue
from plane.inbound import imap, processing
from plane.inbound.models import ChannelKind, ChannelStatus, InboundChannel, InboundMessage, MessageResult
from plane.inbound.tasks import poll_inbound_channel, poll_inbound_channels

from .conftest import email_bytes
from .fake_imap import FakeIMAP, Mailbox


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


@pytest.fixture
def channel(make_channel):
    return make_channel(ChannelKind.IMAP)


@pytest.mark.contract
class TestPoll:
    def test_reads_unseen_and_marks_them_after_commit(self, box, channel):
        box.deliver(email_bytes(subject="Old"), seen=True)
        box.deliver(email_bytes(subject="One"))
        box.deliver(email_bytes(subject="Two"))
        result = imap.poll_channel(channel.id)
        assert (result.fetched, result.handled) == (2, 2)
        assert sorted(IntakeIssue.objects.values_list("issue__name", flat=True)) == ["One", "Two"]
        assert box.unseen() == []
        conn = FakeIMAP.instances[0]
        assert conn.kwargs["address"] == "203.0.113.10" and conn.kwargs["timeout"] == imap.TIMEOUT_SECONDS
        # Bodies are fetched with PEEK, so reading never marks a message by itself.
        fetches = [call[3] for call in box.calls if call[:2] == ("uid", "FETCH")]
        assert set(fetches) == {"(RFC822.SIZE)", "(BODY.PEEK[])"}
        channel.refresh_from_db()
        assert (
            channel.status == ChannelStatus.OK
            and channel.consecutive_failures == 0
            and channel.poll_lease_until is None
        )

    def test_failed_message_stays_unseen(self, box, channel):
        box.deliver(email_bytes(subject="Breaks"))
        with mock.patch.object(processing, "create_intake_item", side_effect=RuntimeError("db down")):
            result = imap.poll_channel(channel.id)
        assert (result.fetched, result.handled) == (1, 0)
        assert len(box.unseen()) == 1 and not IntakeIssue.objects.exists()
        imap.poll_channel(channel.id)
        assert box.unseen() == [] and IntakeIssue.objects.count() == 1

    def test_mark_failure_after_commit_is_a_duplicate_next_time(self, box, channel):
        box.deliver(email_bytes(subject="Once"))
        box.fail_on = "store"  # the connection drops after the message committed, before it is marked
        assert imap.poll_channel(channel.id) is None
        assert IntakeIssue.objects.count() == 1 and len(box.unseen()) == 1
        box.fail_on = None
        result = imap.poll_channel(channel.id)
        assert result.handled == 1 and result.results == {"created": 1}
        assert box.unseen() == [] and IntakeIssue.objects.count() == 1

    def test_max_messages_per_poll(self, box, channel):
        channel.max_messages_per_poll = 2
        channel.save()
        for n in range(5):
            box.deliver(email_bytes(subject=f"M{n}"))
        imap.poll_channel(channel.id)
        assert len(box.unseen()) == 3
        assert sorted(IntakeIssue.objects.values_list("issue__name", flat=True)) == ["M0", "M1"]

    def test_oversized_not_downloaded(self, box, channel):
        channel.max_message_bytes = 2048
        channel.save()
        box.deliver(email_bytes(text="x" * 10000))
        imap.poll_channel(channel.id)
        assert box.unseen() == []
        assert InboundMessage.objects.get().result == MessageResult.TOO_LARGE
        assert not any(call[:4] == ("uid", "FETCH", b"1", "(BODY.PEEK[])") for call in box.calls)

    def test_move_with_move_capability(self, box, channel):
        box.capabilities = ("IMAP4REV1", "MOVE")
        box.folders["Done"] = []
        channel.imap_processed_folder = "Done"
        channel.save()
        box.deliver(email_bytes())
        imap.poll_channel(channel.id)
        assert box.folders["INBOX"] == [] and len(box.folders["Done"]) == 1

    def test_move_without_move_capability(self, box, channel):
        box.folders["Done"] = []
        channel.imap_processed_folder = "Done"
        channel.save()
        box.deliver(email_bytes())
        imap.poll_channel(channel.id)
        assert box.folders["INBOX"] == [] and len(box.folders["Done"]) == 1
        assert ("expunge",) in box.calls

    def test_starttls(self, box, channel):
        channel.imap_security = "starttls"
        channel.imap_port = 143
        channel.save()
        box.deliver(email_bytes())
        imap.poll_channel(channel.id)
        assert box.calls[0] == ("starttls",) and box.unseen() == []

    def test_folder_name_is_quoted(self, box, channel):
        box.folders['Support "EU"'] = []
        box.deliver(email_bytes(), folder='Support "EU"')
        channel.imap_folder = 'Support "EU"'
        channel.save()
        imap.poll_channel(channel.id)
        assert box.unseen('Support "EU"') == []


@pytest.mark.contract
class TestErrorsAndBackoff:
    def test_wrong_password_sets_error_and_backs_off(self, box, channel):
        box.password = "changed"
        assert imap.poll_channel(channel.id) is None
        channel.refresh_from_db()
        assert channel.status == ChannelStatus.ERROR and "AUTHENTICATIONFAILED" in channel.last_error
        assert channel.consecutive_failures == 1 and "s3cret" not in channel.last_error
        first_delay = channel.next_poll_at - channel.last_error_at
        # The first failure waits one interval; each further one doubles it.
        assert timedelta(seconds=290) < first_delay <= timedelta(seconds=301)
        imap.poll_channel(channel.id)
        channel.refresh_from_db()
        assert channel.consecutive_failures == 2
        assert channel.next_poll_at - channel.last_error_at > first_delay
        box.password = "s3cret"
        imap.poll_channel(channel.id)
        channel.refresh_from_db()
        assert channel.status == ChannelStatus.OK and channel.consecutive_failures == 0 and channel.last_error == ""

    def test_backoff_is_capped(self, channel):
        channel.consecutive_failures = 30
        assert imap.backoff(channel) == imap.MAX_BACKOFF

    def test_connection_refused(self, box, channel):
        box.fail_on = "connect"
        imap.poll_channel(channel.id)
        channel.refresh_from_db()
        assert channel.status == ChannelStatus.ERROR and "Connection refused" in channel.last_error

    def test_missing_folder(self, box, channel):
        channel.imap_folder = "Nope"
        channel.save()
        imap.poll_channel(channel.id)
        channel.refresh_from_db()
        assert "SELECT failed" in channel.last_error

    def test_intake_turned_off(self, box, channel, project):
        project.intake_view = False
        project.save()
        box.deliver(email_bytes())
        imap.poll_channel(channel.id)
        channel.refresh_from_db()
        assert channel.status == ChannelStatus.ERROR and len(box.unseen()) == 1

    def test_lease_prevents_parallel_polls(self, box, channel):
        InboundChannel.objects.filter(pk=channel.pk).update(poll_lease_until=timezone.now() + timedelta(minutes=5))
        box.deliver(email_bytes())
        assert imap.poll_channel(channel.id) is None and FakeIMAP.instances == []
        InboundChannel.objects.filter(pk=channel.pk).update(poll_lease_until=timezone.now() - timedelta(seconds=1))
        assert imap.poll_channel(channel.id).handled == 1

    def test_private_hosts_refused_unless_allowed(self, channel, settings):
        with pytest.raises(imap.ImapError, match="not allowed"):
            imap._address("127.0.0.1")
        settings.INBOUND_IMAP_ALLOWED_HOSTS = ["127.0.0.1"]
        assert imap._address("127.0.0.1") == "127.0.0.1"

    def test_check_connection(self, box, channel):
        box.deliver(email_bytes())
        assert imap.check_connection(channel) == {"ok": True, "unseen": 1}
        assert box.unseen() and FakeIMAP.instances[0].readonly


@pytest.mark.contract
class TestScheduling:
    def test_claim_due(self, channel, make_channel, project):
        now = timezone.now()
        later = make_channel(ChannelKind.IMAP)
        InboundChannel.objects.filter(pk=later.pk).update(next_poll_at=now + timedelta(minutes=3))
        off = make_channel(ChannelKind.IMAP, is_enabled=False)
        make_channel()  # a webhook is never polled
        assert imap.claim_due(now) == [str(channel.id)]
        channel.refresh_from_db()
        assert channel.next_poll_at == now + timedelta(seconds=channel.poll_interval_seconds)
        assert imap.claim_due(now) == []
        assert off.id not in [c for c in imap.claim_due(now + timedelta(hours=1))]

    def test_archived_project_not_polled(self, channel, project):
        project.archived_at = timezone.now()
        project.save()
        assert imap.claim_due() == []

    def test_beat_task_queues_each_due_channel(self, channel, tasks):
        assert poll_inbound_channels() == 1
        tasks.poll.delay.assert_called_once_with(str(channel.id))

    def test_poll_task(self, box, channel):
        box.deliver(email_bytes())
        assert poll_inbound_channel(str(channel.id)) == {"fetched": 1, "handled": 1, "created": 1}


@pytest.mark.contract
@pytest.mark.skipif(not os.environ.get("INBOUND_TEST_IMAP_HOST"), reason="no real IMAP server in this environment")
class TestRealServer:
    """Against a real IMAP server (dovecot in the test network): INBOUND_TEST_IMAP_HOST, _PORT, _USER, _PASSWORD,
    with INBOUND_IMAP_ALLOWED_HOSTS and INBOUND_IMAP_CA_FILE set for it. Messages are appended with imaplib first."""

    def test_round_trip(self, make_channel, settings):
        import imaplib
        import ssl
        import time

        host = os.environ["INBOUND_TEST_IMAP_HOST"]
        settings.INBOUND_IMAP_ALLOWED_HOSTS = [host]
        settings.INBOUND_IMAP_CA_FILE = os.environ.get("INBOUND_TEST_IMAP_CA_FILE", "")
        port = int(os.environ.get("INBOUND_TEST_IMAP_PORT", "993"))
        user, password = os.environ["INBOUND_TEST_IMAP_USER"], os.environ["INBOUND_TEST_IMAP_PASSWORD"]
        context = ssl.create_default_context(cafile=settings.INBOUND_IMAP_CA_FILE or None)
        with imaplib.IMAP4_SSL(host, port, ssl_context=context) as conn:
            conn.login(user, password)
            conn.create("Processed")
            conn.append("INBOX", None, imaplib.Time2Internaldate(time.time()), email_bytes(subject="Real IMAP one"))
            conn.append("INBOX", None, imaplib.Time2Internaldate(time.time()), email_bytes(subject="Real IMAP two"))
        channel = make_channel(
            ChannelKind.IMAP,
            imap_host=host,
            imap_port=port,
            imap_username=user,
            imap_password=password,
            imap_processed_folder="Processed",
        )
        assert imap.check_connection(channel)["unseen"] >= 2
        result = imap.poll_channel(channel.id)
        assert result.handled >= 2
        assert {"Real IMAP one", "Real IMAP two"} <= set(IntakeIssue.objects.values_list("issue__name", flat=True))
        with imaplib.IMAP4_SSL(host, port, ssl_context=context) as conn:
            conn.login(user, password)
            conn.select("INBOX")
            assert conn.uid("SEARCH", None, "UNSEEN")[1][0] == b""
            conn.select("Processed")
            assert len(conn.uid("SEARCH", None, "ALL")[1][0].split()) >= 2
