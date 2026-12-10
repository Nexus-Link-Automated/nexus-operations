# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Public web forms: the builder's field schema, what the public page may see, and turning a submission into an
intake item.

A field: `{"id", "label", "type", "required", "options", "placeholder", "help_text", "maps_to"}`.
- `type`: text, textarea, email, select, checkbox.
- `maps_to`: `title` (text), `description` (text, textarea), `email` (email: the sender, used to match a customer),
  `property:<id>` (a custom work item property: text/textarea to TEXT, email to EMAIL or TEXT, select to OPTION by
  option name, checkbox to BOOLEAN), or empty: the answer is listed in the description.

The public page sees the form's title, description, success message and each field's id, label, type, required,
options, placeholder and help text: never the project, the workspace, `maps_to` or a property id.

Spam protection, all without a third party: a honeypot field (filled in: a fake success, nothing stored), a signed
start time with a minimum fill time, a per-IP and per-form hourly limit, and size limits on every answer and on the
whole request.
"""

import html
import re
import time
import uuid

from crum import impersonate
from django.core import signing
from django.core.cache import cache
from django.core.validators import validate_email
from django.core.exceptions import ValidationError
from django.db import transaction
from django.utils import timezone

from plane.inbound.bot import intake_bot
from plane.inbound.exceptions import BadRequest, NotFound, TooMany
from plane.inbound.intake_items import create_intake_item
from plane.inbound.models import (
    ChannelKind,
    ChannelStatus,
    InboundChannel,
    InboundMessage,
    MessageResult,
    MessageSource,
)
from plane.inbound.parsing import storable
from plane.inbound.processing import SOURCE_FORM, link_customer, queue_triage
from plane.nexus.models import WorkItemProperty, WorkItemPropertyOption, WorkItemPropertyValue

FIELD_TYPES = ("text", "textarea", "email", "select", "checkbox")
MAX_FIELDS = 20
MAX_OPTIONS = 50
MAX_LENGTH = {"text": 500, "textarea": 10000, "email": 320, "select": 200}
MAX_SUBMISSION_BYTES = 64 * 1024
HONEYPOT = "website"
TOKEN_MAX_AGE_SECONDS = 24 * 3600
FORM_HOURLY_LIMIT = 200
DEFAULT_TITLE = "Contact us"
_FIELD_ID = re.compile(r"^[a-z0-9_]{1,40}$")
_PROPERTY_TYPES = {
    "text": ("TEXT",),
    "textarea": ("TEXT",),
    "email": ("EMAIL", "TEXT"),
    "select": ("OPTION",),
    "checkbox": ("BOOLEAN",),
}
_SALT = "plane.inbound.form"


def _text(value, name: str, limit: int, errors: dict, *, required: bool = False) -> str:
    if value is None:
        value = ""
    if not isinstance(value, str):
        errors[name] = "Must be text."
        return ""
    value = storable(value).strip()
    if required and not value:
        errors[name] = "Required."
    if len(value) > limit:
        errors[name] = f"At most {limit} characters."
    return value[:limit]


def validate_fields(raw, workspace_id) -> list[dict]:
    """The builder's fields, checked and normalised; BadRequest with per-field errors otherwise."""
    if not isinstance(raw, list):
        raise BadRequest("form_fields must be a list.")
    if len(raw) > MAX_FIELDS:
        raise BadRequest(f"A form has at most {MAX_FIELDS} fields.")
    fields, errors, ids, mapped = [], {}, set(), set()
    for index, item in enumerate(raw):
        where = f"form_fields[{index}]"
        if not isinstance(item, dict):
            errors[where] = "Must be an object."
            continue
        unknown = set(item) - {"id", "label", "type", "required", "options", "placeholder", "help_text", "maps_to"}
        if unknown:
            errors[where] = f"Unknown keys: {', '.join(sorted(unknown))}."
            continue
        field_errors: dict = {}
        field_id = item.get("id") or f"field_{uuid.uuid4().hex[:8]}"
        if not isinstance(field_id, str) or not _FIELD_ID.match(field_id) or field_id == HONEYPOT:
            field_errors["id"] = "Use 1-40 lower-case letters, digits or underscores (not 'website')."
        elif field_id in ids:
            field_errors["id"] = "Must be unique."
        ids.add(field_id)
        label = _text(item.get("label"), "label", 200, field_errors, required=True)
        kind = item.get("type")
        if kind not in FIELD_TYPES:
            field_errors["type"] = f"One of {', '.join(FIELD_TYPES)}."
        options = item.get("options") or []
        if kind == "select":
            if not isinstance(options, list) or not options or len(options) > MAX_OPTIONS:
                field_errors["options"] = f"A select needs 1-{MAX_OPTIONS} options."
                options = []
            else:
                options = [_text(option, "options", 200, field_errors, required=True) for option in options]
                if len(set(options)) != len(options):
                    field_errors["options"] = "Options must be unique."
        else:
            options = []
        maps_to = item.get("maps_to") or ""
        if not isinstance(maps_to, str):
            field_errors["maps_to"] = "Must be text."
            maps_to = ""
        if maps_to in ("title", "description", "email"):
            allowed = {"title": ("text",), "description": ("text", "textarea"), "email": ("email",)}[maps_to]
            if kind not in allowed:
                field_errors["maps_to"] = f"{maps_to} takes a {' or '.join(allowed)} field."
            if maps_to in mapped:
                field_errors["maps_to"] = f"Only one field can map to {maps_to}."
            mapped.add(maps_to)
        elif maps_to.startswith("property:"):
            prop = _property(maps_to.split(":", 1)[1], workspace_id)
            if prop is None:
                field_errors["maps_to"] = "No active property with that id in this workspace."
            elif kind in _PROPERTY_TYPES and prop.property_type not in _PROPERTY_TYPES[kind]:
                field_errors["maps_to"] = f"A {kind} field cannot fill a {prop.property_type} property."
            elif kind == "select":
                names = set(
                    WorkItemPropertyOption.objects.filter(property=prop, is_active=True).values_list("name", flat=True)
                )
                if not set(options) <= names:
                    field_errors["options"] = "Each option must be one of the property's options."
            if maps_to in mapped:
                field_errors["maps_to"] = "Only one field can fill a property."
            mapped.add(maps_to)
        elif maps_to:
            field_errors["maps_to"] = "title, description, email, property:<id> or empty."
        required = item.get("required", False)
        if not isinstance(required, bool):
            field_errors["required"] = "Must be true or false."
        if field_errors:
            errors[where] = field_errors
            continue
        fields.append(
            {
                "id": field_id,
                "label": label,
                "type": kind,
                "required": required,
                "options": options,
                "placeholder": _text(item.get("placeholder"), "placeholder", 200, {}),
                "help_text": _text(item.get("help_text"), "help_text", 500, {}),
                "maps_to": maps_to,
            }
        )
    if errors:
        raise BadRequest("The form fields are not valid.", extra={"errors": errors})
    return fields


def _property(property_id: str, workspace_id) -> WorkItemProperty | None:
    try:
        uuid.UUID(str(property_id))
    except ValueError:
        return None
    return WorkItemProperty.objects.filter(pk=property_id, workspace_id=workspace_id, is_active=True).first()


# --------------------------------------------------------------------------- the public side


def public_form(anchor: str) -> InboundChannel:
    channel = (
        InboundChannel.objects.select_related("project", "project__workspace")
        .filter(
            kind=ChannelKind.FORM,
            form_anchor=anchor,
            is_enabled=True,
            project__archived_at__isnull=True,
            project__deleted_at__isnull=True,
            project__intake_view=True,
        )
        .first()
    )
    if channel is None or not anchor:
        raise NotFound("This form does not exist or is closed.")
    return channel


def start_token(channel: InboundChannel, now: float | None = None) -> str:
    """When the page loaded, signed: the submission must come at least `form_min_fill_seconds` later."""
    return signing.dumps({"a": channel.form_anchor or "", "t": now if now is not None else time.time()}, salt=_SALT)


def public_payload(channel: InboundChannel) -> dict:
    return {
        # Never the channel's name: that is the admins' label for it, not something to show the public.
        "title": channel.form_title or DEFAULT_TITLE,
        "description": channel.form_description,
        "success_message": channel.form_success_message,
        "fields": [
            {key: field[key] for key in ("id", "label", "type", "required", "options", "placeholder", "help_text")}
            for field in channel.form_fields or []
        ],
        "honeypot": HONEYPOT,
        "token": start_token(channel),
    }


def _elapsed(channel: InboundChannel, token: str) -> float:
    try:
        value = signing.loads(token or "", salt=_SALT, max_age=TOKEN_MAX_AGE_SECONDS)
    except signing.SignatureExpired:
        raise BadRequest("This form was opened too long ago. Reload the page and try again.", code="FORM_EXPIRED")
    except signing.BadSignature:
        raise BadRequest("Reload the page and try again.", code="FORM_TOKEN_INVALID") from None
    if (
        not isinstance(value, dict)
        or value.get("a") != (channel.form_anchor or "")
        or not isinstance(value.get("t"), (int, float))
    ):
        raise BadRequest("Reload the page and try again.", code="FORM_TOKEN_INVALID")
    return time.time() - value["t"]


def _count(key: str, limit: int) -> bool:
    """Count one more in this hour's window; False when the limit was already reached."""
    cache.add(key, 0, 3600)
    try:
        value = cache.incr(key)
    except ValueError:
        cache.set(key, 1, 3600)
        value = 1
    return value <= limit


def check_rate(channel: InboundChannel, ip: str) -> None:
    if not _count(f"inbound:form:{channel.id}:ip:{ip}", channel.form_hourly_limit_per_ip):
        raise TooMany("Too many submissions from your network. Try again later.", code="RATE_LIMITED")
    if not _count(f"inbound:form:{channel.id}:all", FORM_HOURLY_LIMIT):
        raise TooMany("This form is receiving too many submissions. Try again later.", code="RATE_LIMITED")


def _answers(channel: InboundChannel, values) -> dict:
    if not isinstance(values, dict):
        raise BadRequest("values must be an object.")
    fields = {field["id"]: field for field in channel.form_fields or []}
    unknown = set(values) - set(fields)
    if unknown:
        raise BadRequest("Unknown fields.", extra={"errors": {key: "Unknown field." for key in sorted(unknown)}})
    answers, errors = {}, {}
    for field_id, field in fields.items():
        value = values.get(field_id)
        kind = field["type"]
        if kind == "checkbox":
            if value is None:
                value = False
            if not isinstance(value, bool):
                errors[field_id] = "Must be true or false."
            elif field["required"] and not value:
                errors[field_id] = "Required."
            answers[field_id] = value is True
            continue
        text = _text(value, field_id, MAX_LENGTH[kind], errors, required=field["required"])
        if text and kind == "email":
            try:
                validate_email(text)
            except ValidationError:
                errors[field_id] = "Not a valid email address."
        if text and kind == "select" and text not in field["options"]:
            errors[field_id] = "Not one of the options."
        answers[field_id] = text
    if errors:
        raise BadRequest("Some answers are not valid.", code="INVALID_ANSWERS", extra={"errors": errors})
    return answers


def _description(channel: InboundChannel, answers: dict) -> tuple[str, str, str]:
    """Title, description HTML and the sender's email from the answers."""
    title, email, parts, listed = "", "", [], []
    for field in channel.form_fields or []:
        value = answers.get(field["id"])
        target = field["maps_to"]
        if target == "title":
            title = value or ""
        elif target == "email":
            email = (value or "").lower()
            if value:
                listed.append((field["label"], value))
        elif target == "description":
            if value:
                parts.append("".join(f"<p>{html.escape(line)}</p>" for line in value.splitlines() if line.strip()))
        elif not target.startswith("property:"):
            if isinstance(value, bool):
                listed.append((field["label"], "Yes" if value else "No"))
            elif value:
                listed.append((field["label"], value))
    rows = "".join(
        f"<li><p><strong>{html.escape(label)}:</strong> {html.escape(str(value))}</p></li>" for label, value in listed
    )
    description = "".join(parts) + (f"<ul>{rows}</ul>" if rows else "")
    title = title or f"{channel.form_title or channel.name}: new submission"
    return title, description or "<p></p>", email


def _write_properties(channel: InboundChannel, issue, answers: dict) -> None:
    for field in channel.form_fields or []:
        target = field["maps_to"]
        value = answers.get(field["id"])
        if not target.startswith("property:") or value in ("", None):
            continue
        prop = _property(target.split(":", 1)[1], channel.workspace_id)
        if prop is None:
            continue
        columns = {}
        if prop.property_type in ("TEXT", "EMAIL") and isinstance(value, str):
            columns["value_text"] = value
        elif prop.property_type == "BOOLEAN" and isinstance(value, bool):
            columns["value_boolean"] = value
        elif prop.property_type == "OPTION":
            option = WorkItemPropertyOption.objects.filter(property=prop, name=value, is_active=True).first()
            if option is None:
                continue
            columns["value_option"] = option
        else:
            continue
        WorkItemPropertyValue.objects.create(
            workspace_id=issue.workspace_id, project_id=issue.project_id, issue=issue, property=prop, **columns
        )


def submit(channel: InboundChannel, body, ip: str) -> dict:
    """Handle one submission. Returns what the page shows; spam gets the same answer and is not stored."""
    if not isinstance(body, dict):
        raise BadRequest("The submission must be a JSON object.")
    success = {"message": channel.form_success_message or "Thank you. We received your request."}
    if body.get(HONEYPOT):
        return success
    elapsed = _elapsed(channel, body.get("token") or "")
    if elapsed < channel.form_min_fill_seconds:
        raise BadRequest("That was quick. Wait a moment and send the form again.", code="TOO_FAST")
    answers = _answers(channel, body.get("values") or {})
    check_rate(channel, ip)
    title, description, email = _description(channel, answers)
    project = channel.project
    bot = intake_bot(project.workspace)
    with transaction.atomic(), impersonate(bot):
        intake_issue = create_intake_item(
            project=project,
            actor=bot,
            name=title,
            description_html=description,
            source=SOURCE_FORM,
            source_email=email,
            extra={"channel_id": str(channel.id), "submitted_at": timezone.now().isoformat()},
        )
        _write_properties(channel, intake_issue.issue, answers)
        row = InboundMessage(
            workspace_id=channel.workspace_id,
            project_id=channel.project_id,
            channel=channel,
            source=MessageSource.FORM,
            sender_email=email,
            subject=title[:255],
            result=MessageResult.CREATED,
            issue=intake_issue.issue,
            intake_issue=intake_issue,
        )
        if email and channel.match_customers:
            link_customer(row, intake_issue.issue, title, description)
        row.save()
        queue_triage(channel, intake_issue)
    # The channel's health in the settings: a form that stores submissions is working.
    InboundChannel.objects.filter(pk=channel.pk).update(
        status=ChannelStatus.OK, last_success_at=timezone.now(), consecutive_failures=0, last_error=""
    )
    return success
