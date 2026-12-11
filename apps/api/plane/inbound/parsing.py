# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Reading an email with the standard library (`email`, `policy.default`) into what an intake item needs.

Every value read here comes from the sender and is untrusted: the body is sanitised before it is stored, and remote
images are dropped so that opening the item never tells the sender it was read.
"""

import hashlib
import html
import re
from dataclasses import dataclass, field
from email import message_from_bytes, policy
from email.message import EmailMessage
from email.utils import getaddresses

import nh3

from plane.inbound.intake_items import Attachment
from plane.utils.content_validator import ALLOWED_TAGS, ATTRIBUTES, SAFE_PROTOCOLS

_ID = re.compile(r"<([^<>\s]+)>")
# Precedence values that mean "nobody typed this": bulk mail, mailing lists and auto-responders.
_AUTO_PRECEDENCE = {"bulk", "junk", "list", "auto_reply"}
_AUTO_HEADERS = ("x-autoreply", "x-autorespond", "x-auto-reply", "x-autoresponder")
# No images (opening the item must not tell the sender it was read) and no mentions (an outsider must not be able
# to notify or subscribe workspace users by writing the editor's mention tag into a mail).
_EMAIL_TAGS = set(ALLOWED_TAGS) - {"img", "image-component", "mention-component"}
# What Postgres cannot store in text (NUL) or Python cannot encode as UTF-8 (lone surrogates, which the email parser
# makes of undecodable bytes): stripped from every value read from a message, so that no header breaks the database.
_UNSTORABLE = re.compile("[\x00\ud800-\udfff]")
# Longer Message-IDs are stored as a hash: a unique index entry has a size limit, and the sender chooses the value.
MAX_MESSAGE_ID = 255


@dataclass
class ParsedEmail:
    message_id: str
    subject: str
    sender_email: str
    sender_name: str
    in_reply_to: list[str] = field(default_factory=list)
    references: list[str] = field(default_factory=list)
    html: str = ""
    text: str = ""
    attachments: list[Attachment] = field(default_factory=list)
    auto_reply_reason: str = ""


def storable(value) -> str:
    return _UNSTORABLE.sub("", value) if value else ""


def _normal_id(value: str) -> str:
    value = storable(value).lower()
    if len(value) > MAX_MESSAGE_ID:
        return f"sha256-{hashlib.sha256(value.encode()).hexdigest()}@long-id.invalid"
    return value


def message_ids(value) -> list[str]:
    """The Message-IDs in a header value, normalised: no angle brackets, lower case, long ones hashed."""
    if not value:
        return []
    value = str(value)
    found = _ID.findall(value)
    if not found and value.strip() and " " not in value.strip():
        found = [value.strip().strip("<>")]
    return [normal for normal in (_normal_id(item) for item in found if item) if normal]


def parse_bytes(raw: bytes) -> EmailMessage:
    return message_from_bytes(raw, policy=policy.default)


def _header(msg, name: str) -> str:
    try:
        value = msg.get(name)
    except Exception:  # a header the policy cannot parse
        value = None
    if value is None:
        return ""
    return " ".join(storable(str(value)).split())


def auto_reply_reason(msg) -> str:
    auto_submitted = _header(msg, "Auto-Submitted").lower()
    if auto_submitted and auto_submitted != "no":
        return f"Auto-Submitted: {auto_submitted[:40]}"
    precedence = _header(msg, "Precedence").lower()
    if precedence in _AUTO_PRECEDENCE:
        return f"Precedence: {precedence}"
    for name in _AUTO_HEADERS:
        if msg.get(name) is not None:
            return f"{name} header"
    if msg.get_content_type() == "multipart/report":
        return "delivery report"
    return ""


def _sender(msg) -> tuple[str, str]:
    for name in ("From", "Reply-To"):
        raw = msg.get_all(name) or []
        try:
            addresses = getaddresses([str(value) for value in raw])
        except Exception:
            addresses = []
        for display, address in addresses:
            display, address = storable(display), storable(address).strip().lower()
            if "@" in address and " " not in address:
                return address[:320], " ".join((display or "").split())[:255]
    return "", ""


def _decoded(part) -> str:
    try:
        content = part.get_content()
        if isinstance(content, str):
            return storable(content)
    except Exception:  # an unknown charset or a broken transfer encoding
        pass
    payload = part.get_payload(decode=True) or b""
    return storable(payload.decode("utf-8", errors="replace"))


def _is_attachment(part) -> bool:
    if part.is_multipart() or part.get_content_type() == "message/rfc822":
        return False
    disposition = (part.get_content_disposition() or "").lower()
    return disposition == "attachment" or bool(part.get_filename())


def parse(msg: EmailMessage, raw: bytes | None = None) -> ParsedEmail:
    sender_email, sender_name = _sender(msg)
    ids = message_ids(_header(msg, "Message-ID"))
    message_id = ids[0] if ids else ""
    if not message_id:
        # No Message-ID: the content stands in for one, so the same message read twice is still one message.
        digest = hashlib.sha256(raw if raw is not None else msg.as_bytes()).hexdigest()
        message_id = f"sha256-{digest}@inbound.invalid"
    parsed = ParsedEmail(
        message_id=message_id,
        subject=_header(msg, "Subject")[:255],
        sender_email=sender_email,
        sender_name=sender_name,
        in_reply_to=message_ids(_header(msg, "In-Reply-To")),
        references=message_ids(_header(msg, "References"))[-50:],
        auto_reply_reason=auto_reply_reason(msg),
    )
    for part in msg.walk():
        if part.is_multipart():
            continue
        if _is_attachment(part):
            payload = part.get_payload(decode=True) or b""
            parsed.attachments.append(
                Attachment(
                    filename=storable(part.get_filename() or ""),
                    content_type=storable(part.get_content_type()),
                    content=payload,
                )
            )
            continue
        content_type = part.get_content_type()
        if content_type == "text/html" and not parsed.html:
            parsed.html = _decoded(part)
        elif content_type == "text/plain" and not parsed.text:
            parsed.text = _decoded(part)
    return parsed


def text_to_html(text: str) -> str:
    paragraphs = [block.strip("\n") for block in re.split(r"\n\s*\n", (text or "").replace("\r\n", "\n"))]
    return "".join(f"<p>{html.escape(block).replace(chr(10), '<br/>')}</p>" for block in paragraphs if block.strip())


def body_html(parsed: ParsedEmail) -> str:
    """The body as safe HTML: the HTML part without images, scripts or styles, else the text part."""
    if parsed.html.strip():
        try:
            cleaned = nh3.clean(parsed.html, tags=_EMAIL_TAGS, attributes=ATTRIBUTES, url_schemes=SAFE_PROTOCOLS)
        except Exception:
            cleaned = ""
        if re.sub(r"<[^>]*>|\s|&nbsp;", "", cleaned):
            return cleaned
    return text_to_html(parsed.text) or "<p></p>"


def plain_text(parsed: ParsedEmail) -> str:
    if parsed.text.strip():
        return parsed.text
    return re.sub(r"\s+", " ", nh3.clean(parsed.html or "", tags=set())).strip()
