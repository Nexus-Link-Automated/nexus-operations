# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Inbound-email webhook payloads, turned into an `EmailMessage` so they go through the same pipeline as IMAP mail.

Three shapes are read:

- generic JSON: either `{"raw": "<the RFC 822 message>", "raw_encoding": "base64"?}` or
  `{"from", "subject", "text", "html", "message_id", "in_reply_to", "references", "headers", "attachments": [
  {"filename", "content_type", "content": "<base64>"}]}`. `from` is a string or `{"email", "name"}`; `headers` is
  an object or a list of `{"name", "value"}`.
- Postmark's inbound JSON (`FromFull`, `Subject`, `TextBody`, `HtmlBody`, `Headers`, `Attachments`).
- Mailgun's route POST (form fields `from`, `subject`, `body-plain`, `body-html`, `message-headers`, files
  `attachment-N`; or `body-mime` from a MIME route). Its `timestamp`/`token`/`signature` are checked when the channel
  has a signing key: the HMAC, a timestamp within 15 minutes, and a token used only once.
"""

import base64
import binascii
import hashlib
import hmac
import json
import time
from email.message import EmailMessage

from django.core.cache import cache

from plane.inbound.exceptions import BadRequest, Unauthorized

# Headers carried over from a payload: what threading, dedupe and the auto-reply check read.
KEPT_HEADERS = (
    "message-id",
    "in-reply-to",
    "references",
    "auto-submitted",
    "precedence",
    "x-autoreply",
    "x-autorespond",
    "x-auto-reply",
    "x-autoresponder",
    "reply-to",
    "date",
)
MAILGUN_MAX_SKEW_SECONDS = 15 * 60


def _clean(value) -> str:
    return " ".join(str(value or "").split())


def _b64(value, what: str) -> bytes:
    try:
        return base64.b64decode(value or "", validate=False)
    except (binascii.Error, ValueError, TypeError):
        raise BadRequest(f"{what} is not valid base64.") from None


def _set(msg: EmailMessage, name: str, value) -> None:
    value = _clean(value)
    if not value:
        return
    try:
        del msg[name]
        msg[name] = value
    except (ValueError, TypeError):
        # A header the policy refuses (e.g. a malformed address): left out rather than failing the message.
        pass


def build(
    *,
    sender: str,
    subject: str,
    text: str,
    html: str,
    headers: list[tuple[str, str]],
    attachments: list[tuple[str, str, bytes]],
) -> tuple[EmailMessage, int]:
    msg = EmailMessage()
    for name, value in headers:
        if str(name).lower() in KEPT_HEADERS:
            _set(msg, str(name), value)
    _set(msg, "From", sender)
    _set(msg, "Subject", subject)
    text, html = str(text or ""), str(html or "")
    if text:
        msg.set_content(text)
        if html:
            msg.add_alternative(html, subtype="html")
    elif html:
        msg.set_content(html, subtype="html")
    size = len(text.encode()) + len(html.encode())
    for filename, content_type, content in attachments:
        maintype, _, subtype = (content_type or "application/octet-stream").partition("/")
        if not subtype or "/" in subtype:
            maintype, subtype = "application", "octet-stream"
        msg.add_attachment(content, maintype=maintype, subtype=subtype, filename=filename or "attachment")
        size += len(content)
    return msg, size


def _header_pairs(value) -> list[tuple[str, str]]:
    if isinstance(value, dict):
        return [(str(k), str(v)) for k, v in value.items()]
    pairs = []
    for item in value or []:
        if isinstance(item, dict):
            name, val = item.get("name") or item.get("Name"), item.get("value") or item.get("Value")
        elif isinstance(item, (list, tuple)) and len(item) == 2:
            name, val = item
        else:
            continue
        if name:
            pairs.append((str(name), str(val or "")))
    return pairs


def from_generic(data) -> tuple[EmailMessage | bytes, int]:
    """A generic JSON payload: raw MIME bytes, or a message built from its fields."""
    if not isinstance(data, dict):
        raise BadRequest("The payload must be a JSON object.")
    if data.get("raw"):
        raw = data["raw"]
        if not isinstance(raw, str):
            raise BadRequest("raw must be a string.")
        content = _b64(raw, "raw") if data.get("raw_encoding") == "base64" else raw.encode("utf-8", "surrogateescape")
        return content, len(content)
    sender = data.get("from")
    if isinstance(sender, dict):
        name, email = _clean(sender.get("name")), _clean(sender.get("email"))
        sender = f'"{name}" <{email}>' if name else email
    headers = _header_pairs(data.get("headers"))
    for key, header in (("message_id", "Message-ID"), ("in_reply_to", "In-Reply-To"), ("references", "References")):
        if data.get(key):
            value = data[key]
            headers.append((header, " ".join(value) if isinstance(value, list) else str(value)))
    attachments = []
    for item in data.get("attachments") or []:
        if not isinstance(item, dict):
            raise BadRequest("Each attachment must be an object.")
        attachments.append(
            (str(item.get("filename") or ""), str(item.get("content_type") or ""), _b64(item.get("content"), "content"))
        )
    return build(
        sender=sender or "",
        subject=data.get("subject") or "",
        text=data.get("text") or "",
        html=data.get("html") or "",
        headers=headers,
        attachments=attachments,
    )


def from_postmark(data) -> tuple[EmailMessage, int]:
    if not isinstance(data, dict):
        raise BadRequest("The payload must be a JSON object.")
    full = data.get("FromFull") or {}
    email, name = _clean(full.get("Email")), _clean(full.get("Name"))
    sender = (f'"{name}" <{email}>' if name else email) if email else _clean(data.get("From"))
    headers = _header_pairs(data.get("Headers"))
    if not any(name.lower() == "message-id" for name, _ in headers) and data.get("MessageID"):
        # Postmark's own id stands in only when the original Message-ID header is missing.
        headers.append(("Message-ID", f"<{data['MessageID']}@postmark.inbound>"))
    attachments = []
    for item in data.get("Attachments") or []:
        if isinstance(item, dict):
            attachments.append(
                (str(item.get("Name") or ""), str(item.get("ContentType") or ""), _b64(item.get("Content"), "Content"))
            )
    return build(
        sender=sender,
        subject=data.get("Subject") or "",
        text=data.get("TextBody") or "",
        html=data.get("HtmlBody") or "",
        headers=headers,
        attachments=attachments,
    )


def verify_mailgun(fields, signing_key: str) -> None:
    timestamp, token, signature = (str(fields.get(key) or "") for key in ("timestamp", "token", "signature"))
    if not (timestamp and token and signature):
        raise Unauthorized("The Mailgun signature is missing.", code="BAD_SIGNATURE")
    expected = hmac.new(signing_key.encode(), f"{timestamp}{token}".encode(), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(expected, signature):
        raise Unauthorized("The Mailgun signature does not match.", code="BAD_SIGNATURE")
    try:
        skew = abs(time.time() - int(timestamp))
    except ValueError:
        raise Unauthorized("The Mailgun timestamp is not valid.", code="BAD_SIGNATURE") from None
    if skew > MAILGUN_MAX_SKEW_SECONDS:
        raise Unauthorized("The Mailgun signature is too old.", code="BAD_SIGNATURE")
    if not cache.add(
        f"inbound:mailgun-token:{hashlib.sha256(token.encode()).hexdigest()}", 1, 2 * MAILGUN_MAX_SKEW_SECONDS
    ):
        raise Unauthorized("The Mailgun signature was already used.", code="BAD_SIGNATURE")


def from_mailgun(fields, files) -> tuple[EmailMessage | bytes, int]:
    mime = fields.get("body-mime")
    if mime:
        content = str(mime).encode("utf-8", "surrogateescape")
        return content, len(content)
    try:
        headers = _header_pairs(json.loads(fields.get("message-headers") or "[]"))
    except ValueError:
        headers = []
    for key, header in (("Message-Id", "Message-ID"), ("In-Reply-To", "In-Reply-To"), ("References", "References")):
        if fields.get(key) and not any(name.lower() == header.lower() for name, _ in headers):
            headers.append((header, fields.get(key)))
    attachments = []
    for key in sorted(files.keys()):
        upload = files[key]
        attachments.append((upload.name or key, upload.content_type or "", upload.read()))
    return build(
        sender=fields.get("from") or fields.get("sender") or "",
        subject=fields.get("subject") or "",
        text=fields.get("body-plain") or "",
        html=fields.get("body-html") or "",
        headers=headers,
        attachments=attachments,
    )
