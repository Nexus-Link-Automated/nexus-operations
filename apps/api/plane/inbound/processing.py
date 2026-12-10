# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""What happens to one email, however it arrived (IMAP or the webhook).

1. Larger than the channel allows: recorded as `too_large`, nothing else.
2. A Message-ID the project has handled before: nothing (dedupe). A message that failed before is tried again, up
   to `MAX_ATTEMPTS` times in all.
3. An automatic reply (Auto-Submitted, Precedence bulk/junk/list/auto_reply, X-Autoreply, delivery reports): ignored.
   Nothing is ever sent back, so there is no mail loop to break.
4. No sender address, or a sender over the channel's hourly limit: ignored.
5. A reply (In-Reply-To or References naming a Message-ID the project stored), or a subject with the project's
   `[KEY-123]` token from someone who may write there: a comment on that work item.
6. Anything else: a new intake item, with the sender matched to a customer (a customer request is opened and linked).

Each message is one transaction: its row, work item, comment, attachments and customer request commit together,
and the activity, notification and triage tasks are queued only after that commit. The caller (the IMAP poll) marks
the message read only once this has returned.
"""

import hashlib
import html
import logging
import re
import uuid
from dataclasses import dataclass
from datetime import timedelta

from crum import impersonate
from django.db import IntegrityError, transaction
from django.utils import timezone

from plane.db.models import Issue, ProjectMember
from plane.inbound import customers
from plane.inbound.bot import intake_bot
from plane.inbound.intake_items import (
    add_comment,
    attach_files,
    create_intake_item,
    discard_uploads,
    upload_attachments,
)
from plane.inbound.models import InboundChannel, InboundMessage, MessageResult, MessageSource
from plane.inbound.parsing import ParsedEmail, body_html, parse, parse_bytes

logger = logging.getLogger("plane.inbound")

MAX_ATTEMPTS = 3
SOURCE_EMAIL = "EMAIL"
SOURCE_FORM = "FORMS"


@dataclass
class Outcome:
    result: str
    message: InboundMessage | None = None
    duplicate: bool = False
    # A message that can never succeed (the parser cannot read it): recorded as failed, and done with.
    final: bool = False

    @property
    def handled(self) -> bool:
        """Whether the message is done with: the IMAP poll may mark it read."""
        return self.duplicate or self.final or self.result != MessageResult.FAILED


def process_raw(channel: InboundChannel, raw: bytes) -> Outcome:
    if len(raw) > channel.max_message_bytes:
        header, _, _ = raw.partition(b"\r\n\r\n")
        return process_oversized(channel, header[:65536], len(raw))
    try:
        msg = parse_bytes(raw)
    except Exception as exc:  # e.g. RecursionError on parts nested thousands deep
        return _unreadable(channel, raw, exc)
    return process_message(channel, msg, raw=raw)


def _unreadable(channel: InboundChannel, raw: bytes | None, exc: Exception) -> Outcome:
    """A message the parser cannot read. Trying again would fail the same way, and left unread it would block the
    mailbox (the poll reads oldest first), so it is recorded as failed once, keyed by its content, and done with."""
    logger.warning("inbound: a message on channel %s could not be read (%s)", channel.id, exc.__class__.__name__)
    if raw is None:
        raw = repr(exc).encode() + uuid.uuid4().bytes
    outcome = _record_only(
        channel, None, MessageResult.FAILED, f"The message could not be read ({exc.__class__.__name__}).", raw=raw
    )
    if outcome.message is not None and outcome.message.attempts < MAX_ATTEMPTS:
        InboundMessage.objects.filter(pk=outcome.message.pk).update(attempts=MAX_ATTEMPTS)
    return Outcome(outcome.result, outcome.message, duplicate=outcome.duplicate, final=True)


def process_oversized(channel: InboundChannel, header: bytes, size: int) -> Outcome:
    """A message over the channel's size limit, recorded from its headers alone."""
    try:
        parsed = parse(parse_bytes(header), raw=header)
    except Exception:
        parsed = None
    return _record_only(channel, parsed, MessageResult.TOO_LARGE, f"{size} bytes", raw=header)


def process_message(channel: InboundChannel, msg, raw: bytes | None = None, size: int | None = None) -> Outcome:
    size = size if size is not None else (len(raw) if raw is not None else None)
    try:
        parsed = parse(msg, raw=raw)
    except Exception as exc:
        return _unreadable(channel, raw, exc)
    if size is not None and size > channel.max_message_bytes:
        return _record_only(channel, parsed, MessageResult.TOO_LARGE, f"{size} bytes")
    existing = _existing(channel, parsed.message_id)
    if existing is not None and (existing.result != MessageResult.FAILED or existing.attempts >= MAX_ATTEMPTS):
        return Outcome(existing.result, existing, duplicate=True)
    if parsed.auto_reply_reason:
        return _record_only(channel, parsed, MessageResult.AUTO_REPLY, parsed.auto_reply_reason)
    if not parsed.sender_email:
        return _record_only(channel, parsed, MessageResult.NO_SENDER, "")
    if _over_sender_limit(channel, parsed.sender_email):
        return _record_only(channel, parsed, MessageResult.RATE_LIMITED, f"over {channel.sender_hourly_limit} an hour")
    try:
        return _handle(channel, parsed)
    except _Duplicate as exc:
        return Outcome(exc.row.result, exc.row, duplicate=True)
    except Exception as exc:
        logger.exception("inbound: message %s on channel %s failed", parsed.message_id, channel.id)
        return _record_failure(channel, parsed, exc)


class _Duplicate(Exception):
    def __init__(self, row):
        self.row = row


def _existing(channel, message_id: str) -> InboundMessage | None:
    return InboundMessage.objects.filter(project_id=channel.project_id, message_id=message_id).first()


def _over_sender_limit(channel, sender_email: str) -> bool:
    since = timezone.now() - timedelta(hours=1)
    count = InboundMessage.objects.filter(
        project_id=channel.project_id,
        sender_email=sender_email,
        created_at__gte=since,
        result__in=[MessageResult.CREATED, MessageResult.COMMENTED],
    ).count()
    return count >= channel.sender_hourly_limit


def _fields(channel, parsed: ParsedEmail | None) -> dict:
    return {
        "workspace_id": channel.workspace_id,
        "project_id": channel.project_id,
        "channel": channel,
        "source": MessageSource.EMAIL,
        "sender_email": parsed.sender_email if parsed else "",
        "sender_name": parsed.sender_name if parsed else "",
        "subject": parsed.subject if parsed else "",
    }


def _record_only(channel, parsed: ParsedEmail | None, result: str, detail: str, raw: bytes | None = None) -> Outcome:
    """Record an ignored message, so it is not read again and the channel's log shows why."""
    message_id = parsed.message_id if parsed else ""
    if not message_id and raw is not None:
        message_id = f"sha256-{hashlib.sha256(raw).hexdigest()}@inbound.invalid"
    existing = _existing(channel, message_id) if message_id else None
    if existing is not None and existing.result != MessageResult.FAILED:
        return Outcome(existing.result, existing, duplicate=True)
    try:
        with transaction.atomic():
            if existing is not None:
                existing.result, existing.detail = result, detail[:1000]
                existing.save(update_fields=["result", "detail", "updated_at"])
                row = existing
            else:
                row = InboundMessage.objects.create(
                    message_id=message_id, result=result, detail=detail[:1000], **_fields(channel, parsed)
                )
    except IntegrityError:
        row = _existing(channel, message_id)
        return Outcome(row.result if row else result, row, duplicate=True)
    return Outcome(result, row)


def _record_failure(channel, parsed: ParsedEmail, exc: Exception) -> Outcome:
    detail = f"{exc.__class__.__name__}: {str(exc)[:300]}"
    with transaction.atomic():
        row = (
            InboundMessage.objects.select_for_update()
            .filter(project_id=channel.project_id, message_id=parsed.message_id)
            .first()
        )
        if row is None:
            try:
                with transaction.atomic():
                    row = InboundMessage.objects.create(
                        message_id=parsed.message_id,
                        result=MessageResult.FAILED,
                        detail=detail,
                        **_fields(channel, parsed),
                    )
            except IntegrityError:
                row = _existing(channel, parsed.message_id)
        elif row.result == MessageResult.FAILED:
            row.attempts += 1
            row.detail = detail
            row.save(update_fields=["attempts", "detail", "updated_at"])
    if row is not None and row.result != MessageResult.FAILED:
        # A concurrent delivery of the same message succeeded meanwhile.
        return Outcome(row.result, row, duplicate=True)
    # Given up on after MAX_ATTEMPTS: handled, so a poison message does not block the mailbox.
    gave_up = row is not None and row.attempts >= MAX_ATTEMPTS
    return Outcome(MessageResult.FAILED, row, duplicate=gave_up)


def _thread_target(channel, parsed: ParsedEmail) -> Issue | None:
    ids = list(dict.fromkeys(parsed.in_reply_to + parsed.references))
    if ids:
        row = (
            InboundMessage.objects.filter(
                project_id=channel.project_id, message_id__in=ids, issue__isnull=False, issue__deleted_at__isnull=True
            )
            .select_related("issue")
            .order_by("-created_at")
            .first()
        )
        if row is not None:
            return row.issue
    identifier = channel.project.identifier
    found = re.search(rf"\[{re.escape(identifier)}-(\d+)\]", parsed.subject or "", re.IGNORECASE)
    if not found:
        return None
    issue = Issue.objects.filter(project_id=channel.project_id, sequence_id=int(found.group(1))).first()
    if issue is None:
        return None
    # A subject token is easy to guess, so it only threads mail from someone already on the work item's
    # conversation (an earlier inbound sender of it) or a member of the project.
    known_sender = InboundMessage.objects.filter(
        project_id=channel.project_id, issue=issue, sender_email=parsed.sender_email
    ).exists()
    member = ProjectMember.objects.filter(
        project_id=channel.project_id, member__email__iexact=parsed.sender_email, is_active=True
    ).exists()
    return issue if (known_sender or member) else None


def sender_line(name: str, email: str) -> str:
    who = f"{html.escape(name)} &lt;{html.escape(email)}&gt;" if name else html.escape(email)
    return f"<p><strong>From:</strong> {who}</p>"


def _skipped_note(skipped: list[str]) -> str:
    if not skipped:
        return ""
    items = "".join(f"<li><p>{html.escape(item)}</p></li>" for item in skipped)
    return f"<p><em>Attachments not added:</em></p><ul>{items}</ul>"


def _handle(channel: InboundChannel, parsed: ParsedEmail) -> Outcome:
    project = channel.project
    bot = intake_bot(project.workspace)
    stored, skipped = upload_attachments(project.workspace, parsed.attachments)
    body = body_html(parsed)
    try:
        with transaction.atomic(), impersonate(bot):
            row = _claim_row(channel, parsed)
            target = _thread_target(channel, parsed)
            if target is not None:
                comment_html = sender_line(parsed.sender_name, parsed.sender_email) + body + _skipped_note(skipped)
                comment = add_comment(target, comment_html, bot)
                attach_files(target, stored, bot)
                row.result, row.issue, row.comment = MessageResult.COMMENTED, target, comment
                row.save(update_fields=["result", "issue", "comment", "detail", "updated_at"])
                return Outcome(row.result, row)
            description = sender_line(parsed.sender_name, parsed.sender_email) + body + _skipped_note(skipped)
            intake_issue = create_intake_item(
                project=project,
                actor=bot,
                name=parsed.subject or f"Email from {parsed.sender_email}",
                description_html=description,
                source=SOURCE_EMAIL,
                source_email=parsed.sender_email,
                extra={"channel_id": str(channel.id), "message_id": parsed.message_id},
            )
            attach_files(intake_issue.issue, stored, bot)
            row.result, row.issue, row.intake_issue = MessageResult.CREATED, intake_issue.issue, intake_issue
            if channel.match_customers:
                link_customer(row, intake_issue.issue, parsed.subject, description)
            row.save()
            queue_triage(channel, intake_issue)
            return Outcome(row.result, row)
    except BaseException:
        discard_uploads(stored)
        raise


def _claim_row(channel, parsed: ParsedEmail) -> InboundMessage:
    """This message's row, locked: a retry of a failed one, or a new one (a concurrent twin makes it a duplicate)."""
    row = (
        InboundMessage.objects.select_for_update()
        .filter(project_id=channel.project_id, message_id=parsed.message_id)
        .first()
    )
    if row is not None:
        if row.result != MessageResult.FAILED:
            raise _Duplicate(row)
        row.attempts += 1
        row.detail = ""
        return row
    try:
        with transaction.atomic():
            return InboundMessage.objects.create(
                message_id=parsed.message_id, result=MessageResult.FAILED, **_fields(channel, parsed)
            )
    except IntegrityError:
        raise _Duplicate(_existing(channel, parsed.message_id)) from None


def link_customer(row: InboundMessage, issue, name: str, description_html: str) -> None:
    match = customers.match_customer(row.workspace_id, row.sender_email)
    row.customer_match = match.how
    if match.customer is not None:
        row.customer = match.customer
        row.customer_request = customers.open_request(match.customer, issue, name, description_html)


def queue_triage(channel: InboundChannel, intake_issue) -> None:
    if not channel.ai_triage:
        return
    from plane.inbound.tasks import triage_intake_item

    transaction.on_commit(lambda: triage_intake_item.delay(str(intake_issue.id), str(channel.id)))
