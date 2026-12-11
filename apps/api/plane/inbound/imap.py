# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Reading an IMAP mailbox: the unseen messages of one folder, oldest first, at most `max_messages_per_poll` a poll.

Only TLS connections are made (implicit TLS, or STARTTLS before login), with the system's certificate checks.
A message is fetched with `BODY.PEEK[]`, which leaves it unread, and is marked `\\Seen` (or moved to the processed
folder) only after its transaction committed. A crash in between means the message is read again on the next poll,
where the stored Message-ID makes it a no-op.

The calls used: `IMAP4_SSL`/`IMAP4` + `starttls`, `login`, `select`, `uid("SEARCH")`, `uid("FETCH")` (size, then
the body), `uid("STORE")`, `uid("COPY")`/`uid("MOVE")`, `expunge`, `logout`. The tests' fake implements exactly these.
"""

import imaplib
import logging
import re
import socket
import ssl
from dataclasses import dataclass, field
from datetime import timedelta

from django.conf import settings
from django.db import transaction
from django.db.models import Q
from django.utils import timezone

from plane.inbound.models import ChannelKind, ChannelStatus, ImapSecurity, InboundChannel
from plane.inbound.processing import process_oversized, process_raw
from plane.inbound.secrets import decrypt
from plane.utils.ip_address import resolve_and_validate

logger = logging.getLogger("plane.inbound")

TIMEOUT_SECONDS = 30
LEASE = timedelta(minutes=10)
MAX_BACKOFF = timedelta(hours=6)
_SIZE = re.compile(rb"RFC822\.SIZE (\d+)")


class _PinnedSSL(imaplib.IMAP4_SSL):
    """Implicit TLS to the address that was checked, with the certificate checked against the host name."""

    def __init__(self, host, port, *, address, **kwargs):
        self._address = address
        super().__init__(host, port, **kwargs)

    def _create_socket(self, timeout):
        sock = socket.create_connection((self._address, self.port), timeout)
        return self.ssl_context.wrap_socket(sock, server_hostname=self.host)


class _Pinned(imaplib.IMAP4):
    """A plain connection to the address that was checked; `connect` upgrades it with STARTTLS before login."""

    def __init__(self, host, port, *, address, **kwargs):
        self._address = address
        super().__init__(host, port, **kwargs)

    def _create_socket(self, timeout):
        return socket.create_connection((self._address, self.port), timeout)


# Swapped in tests for a fake that implements the same calls.
IMAP4_SSL = _PinnedSSL
IMAP4 = _Pinned


class ImapError(Exception):
    pass


@dataclass
class PollResult:
    fetched: int = 0
    handled: int = 0
    results: dict = field(default_factory=dict)


def _check(typ, data, what: str):
    if typ != "OK":
        detail = b" ".join(item for item in (data or []) if isinstance(item, bytes)).decode("utf-8", "replace")
        raise ImapError(f"{what} failed: {detail[:200]}")
    return data


def _quote(folder: str) -> str:
    return '"' + folder.replace("\\", "\\\\").replace('"', '\\"') + '"'


def _address(host: str) -> str:
    """The address to connect to. A private, loopback or link-local one is refused unless the host is listed in
    `INBOUND_IMAP_ALLOWED_HOSTS`: a project admin must not be able to probe the server's own network."""
    allowed = {h.strip().lower() for h in getattr(settings, "INBOUND_IMAP_ALLOWED_HOSTS", []) if h.strip()}
    try:
        addresses = resolve_and_validate(host, require_safe=host.strip().lower() not in allowed)
    except ValueError as exc:
        raise ImapError(f"Cannot connect to {host}: {exc}") from None
    return addresses[0]


def _tls_context() -> ssl.SSLContext:
    context = ssl.create_default_context()
    ca_file = getattr(settings, "INBOUND_IMAP_CA_FILE", "")
    if ca_file:
        context.load_verify_locations(cafile=ca_file)
    return context


def connect(channel: InboundChannel):
    if not channel.imap_host:
        raise ImapError("No IMAP host is set.")
    address = _address(channel.imap_host)
    context = _tls_context()
    if channel.imap_security == ImapSecurity.STARTTLS:
        conn = IMAP4(channel.imap_host, channel.imap_port, address=address, timeout=TIMEOUT_SECONDS)
        try:
            _check(*conn.starttls(ssl_context=context), "STARTTLS")
        except imaplib.IMAP4.error as exc:
            _logout(conn)
            raise ImapError(f"STARTTLS failed: {str(exc)[:200]}") from None
    else:
        conn = IMAP4_SSL(
            channel.imap_host, channel.imap_port, address=address, ssl_context=context, timeout=TIMEOUT_SECONDS
        )
    try:
        _check(*conn.login(channel.imap_username, decrypt(channel.imap_password_encrypted)), "LOGIN")
    except imaplib.IMAP4.error as exc:
        _logout(conn)
        raise ImapError(f"LOGIN failed: {str(exc)[:200]}") from None
    except UnicodeEncodeError:
        # imaplib sends LOGIN as ASCII; the codec's message would quote the offending character of the password.
        _logout(conn)
        raise ImapError("LOGIN failed: the user name or password has characters IMAP LOGIN cannot send.") from None
    return conn


def _logout(conn) -> None:
    try:
        conn.logout()
    except Exception:
        pass


def check_connection(channel: InboundChannel) -> dict:
    """Connect, log in and open the folder; report how many unseen messages wait. Nothing is read or changed."""
    conn = connect(channel)
    try:
        _check(*conn.select(_quote(channel.imap_folder or "INBOX"), readonly=True), "SELECT")
        data = _check(*conn.uid("SEARCH", None, "UNSEEN"), "SEARCH")
        return {"ok": True, "unseen": len((data[0] or b"").split())}
    finally:
        _logout(conn)


def _size(data) -> int | None:
    for item in data or []:
        blob = item[0] if isinstance(item, tuple) else item
        if isinstance(blob, bytes):
            found = _SIZE.search(blob)
            if found:
                return int(found.group(1))
    return None


def _body(data) -> bytes | None:
    for item in data or []:
        if isinstance(item, tuple) and len(item) >= 2 and isinstance(item[1], bytes):
            return item[1]
    return None


def _done(conn, uid: bytes, channel: InboundChannel, can_move: bool) -> None:
    folder = (channel.imap_processed_folder or "").strip()
    if folder:
        if can_move:
            _check(*conn.uid("MOVE", uid, _quote(folder)), "MOVE")
            return
        _check(*conn.uid("COPY", uid, _quote(folder)), "COPY")
        _check(*conn.uid("STORE", uid, "+FLAGS", "(\\Seen \\Deleted)"), "STORE")
        return
    _check(*conn.uid("STORE", uid, "+FLAGS", "(\\Seen)"), "STORE")


def poll(channel: InboundChannel) -> PollResult:
    result = PollResult()
    conn = connect(channel)
    try:
        _check(*conn.select(_quote(channel.imap_folder or "INBOX")), "SELECT")
        data = _check(*conn.uid("SEARCH", None, "UNSEEN"), "SEARCH")
        uids = (data[0] or b"").split()[: max(1, channel.max_messages_per_poll)]
        can_move = "MOVE" in {str(cap).upper() for cap in getattr(conn, "capabilities", ())}
        expunge = False
        for uid in uids:
            size = _size(_check(*conn.uid("FETCH", uid, "(RFC822.SIZE)"), "FETCH"))
            if size is not None and size > channel.max_message_bytes:
                # Not downloaded: recorded from its headers only.
                header = _body(_check(*conn.uid("FETCH", uid, "(BODY.PEEK[HEADER])"), "FETCH")) or b""
                outcome = process_oversized(channel, header, size)
            else:
                raw = _body(_check(*conn.uid("FETCH", uid, "(BODY.PEEK[])"), "FETCH"))
                if raw is None:
                    continue
                outcome = process_raw(channel, raw)
            result.fetched += 1
            result.results[outcome.result] = result.results.get(outcome.result, 0) + 1
            if outcome.handled:
                _done(conn, uid, channel, can_move)
                result.handled += 1
                expunge = expunge or bool(channel.imap_processed_folder and not can_move)
        if expunge:
            conn.expunge()
    finally:
        _logout(conn)
    return result


# --------------------------------------------------------------------------- scheduling


def claim_due(now=None, limit: int = 50) -> list:
    """The ids of enabled IMAP channels due a poll, each pushed to its next slot so no other beat takes it."""
    now = now or timezone.now()
    with transaction.atomic():
        due = list(
            InboundChannel.objects.select_for_update(skip_locked=True, of=("self",))
            .filter(kind=ChannelKind.IMAP, is_enabled=True, project__archived_at__isnull=True)
            .filter(Q(next_poll_at__isnull=True) | Q(next_poll_at__lte=now))
            .order_by("next_poll_at")[:limit]
        )
        for channel in due:
            channel.next_poll_at = now + timedelta(seconds=max(60, channel.poll_interval_seconds))
            channel.save(update_fields=["next_poll_at", "updated_at"], disable_auto_set_user=True)
    return [str(channel.id) for channel in due]


def _take_lease(channel_id, now) -> bool:
    return bool(
        InboundChannel.objects.filter(pk=channel_id, kind=ChannelKind.IMAP)
        .filter(Q(poll_lease_until__isnull=True) | Q(poll_lease_until__lt=now))
        .update(poll_lease_until=now + LEASE)
    )


def backoff(channel: InboundChannel) -> timedelta:
    base = timedelta(seconds=max(60, channel.poll_interval_seconds))
    return min(base * (2 ** min(channel.consecutive_failures, 10)), MAX_BACKOFF)


def poll_channel(channel_id) -> PollResult | None:
    """Poll one channel under its lease; record the outcome on the channel (status, error, next poll)."""
    now = timezone.now()
    if not _take_lease(channel_id, now):
        return None
    channel = InboundChannel.objects.select_related("project", "project__workspace").filter(pk=channel_id).first()
    try:
        if channel is None or not channel.is_enabled:
            return None
        if not channel.project.intake_view:
            raise ImapError("Intake is turned off for this project.")
        result = poll(channel)
    except (ImapError, imaplib.IMAP4.error, OSError, socket.timeout, ssl.SSLError, EOFError) as exc:
        _failed(channel, exc)
        return None
    except Exception as exc:  # anything else is a bug, but the channel still shows it and backs off
        logger.exception("inbound: polling channel %s failed", channel_id)
        _failed(channel, exc)
        return None
    finally:
        InboundChannel.objects.filter(pk=channel_id).update(poll_lease_until=None)
    InboundChannel.objects.filter(pk=channel_id).update(
        status=ChannelStatus.OK,
        last_success_at=timezone.now(),
        consecutive_failures=0,
        last_error="",
        next_poll_at=timezone.now() + timedelta(seconds=max(60, channel.poll_interval_seconds)),
    )
    return result


def describe_error(exc: Exception) -> str:
    text = f"{exc.__class__.__name__}: {exc}" if str(exc) else exc.__class__.__name__
    return text[:500]


def _failed(channel: InboundChannel | None, exc: Exception) -> None:
    if channel is None:
        return
    failures = channel.consecutive_failures + 1
    delay = backoff(channel)
    InboundChannel.objects.filter(pk=channel.pk).update(
        status=ChannelStatus.ERROR,
        last_error=describe_error(exc),
        last_error_at=timezone.now(),
        consecutive_failures=failures,
        next_poll_at=timezone.now() + delay,
    )
