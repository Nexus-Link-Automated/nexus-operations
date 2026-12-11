# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Creating, changing and removing a project's inbound channels."""

import secrets as _secrets

from django.db import transaction
from django.utils import timezone

from plane.inbound import forms
from plane.inbound.exceptions import BadRequest, Conflict
from plane.inbound.models import ChannelKind, ChannelStatus, InboundChannel
from plane.inbound.secrets import encrypt, hash_token, new_token
from plane.inbound.serializers import COMMON_FIELDS, KIND_FIELDS

MAX_CHANNELS_PER_PROJECT = 20
SECRET_FIELDS = {"imap_password": "imap_password_encrypted", "mailgun_signing_key": "mailgun_signing_key_encrypted"}
REQUIRED_ON_CREATE = {
    ChannelKind.IMAP: ("imap_host", "imap_username", "imap_password"),
    ChannelKind.WEBHOOK: (),
    ChannelKind.FORM: ("form_fields",),
}


def _check_fields(kind: str, data: dict) -> None:
    allowed = set(COMMON_FIELDS) | set(KIND_FIELDS[kind]) | {"kind"}
    extra = sorted(set(data) - allowed)
    if extra:
        raise BadRequest(
            f"Not used by a {kind} channel.",
            code="FIELD_NOT_FOR_KIND",
            extra={"errors": {k: "Not used." for k in extra}},
        )


def _apply(channel: InboundChannel, data: dict) -> None:
    for field, value in data.items():
        if field == "kind":
            continue
        if field in SECRET_FIELDS:
            setattr(channel, SECRET_FIELDS[field], encrypt(value))
        elif field == "form_fields":
            channel.form_fields = forms.validate_fields(value, channel.project.workspace_id)
        else:
            setattr(channel, field, value)


def create(project, data: dict) -> tuple[InboundChannel, str | None]:
    """The new channel, and for a webhook its token (shown once)."""
    kind = data.get("kind")
    if kind not in ChannelKind.values:
        raise BadRequest("kind is required: imap, webhook or form.", extra={"errors": {"kind": "Required."}})
    _check_fields(kind, data)
    missing = [field for field in REQUIRED_ON_CREATE[kind] if not data.get(field)]
    if missing:
        raise BadRequest("Some fields are required.", extra={"errors": {field: "Required." for field in missing}})
    if not project.intake_view:
        raise Conflict("Turn on Intake for this project first.", code="INTAKE_DISABLED")
    if InboundChannel.objects.filter(project=project).count() >= MAX_CHANNELS_PER_PROJECT:
        raise Conflict(f"A project has at most {MAX_CHANNELS_PER_PROJECT} channels.", code="TOO_MANY_CHANNELS")
    channel = InboundChannel(project=project, workspace_id=project.workspace_id, kind=kind)
    _apply(channel, data)
    token = None
    if kind == ChannelKind.WEBHOOK:
        token = new_token()
        channel.webhook_token_hash = hash_token(token)
    if kind == ChannelKind.FORM:
        channel.form_anchor = _secrets.token_urlsafe(16)
        channel.form_title = channel.form_title or channel.name
    if kind == ChannelKind.IMAP:
        channel.next_poll_at = timezone.now()
    channel.save()
    return channel, token


def update(channel: InboundChannel, data: dict) -> InboundChannel:
    if "kind" in data and data["kind"] != channel.kind:
        raise BadRequest("A channel's kind cannot change.", extra={"errors": {"kind": "Cannot change."}})
    _check_fields(channel.kind, data)
    for field in REQUIRED_ON_CREATE[channel.kind]:
        if field in data and not data[field]:
            raise BadRequest("Some fields are required.", extra={"errors": {field: "Required."}})
    with transaction.atomic():
        locked = InboundChannel.objects.select_for_update().select_related("project").get(pk=channel.pk)
        _apply(locked, data)
        if locked.kind == ChannelKind.IMAP and (
            set(data) & {"imap_host", "imap_port", "imap_security", "imap_username", "imap_password", "imap_folder"}
            or data.get("is_enabled") is True
        ):
            # New settings get a fresh start: polled at the next beat, without the old backoff.
            locked.next_poll_at = timezone.now()
            locked.consecutive_failures = 0
            locked.status = ChannelStatus.NEW
            locked.last_error = ""
        locked.save()
    return locked


def rotate(channel: InboundChannel) -> tuple[InboundChannel, dict]:
    """A new webhook token (shown once) or a new public form address; the old one stops working at once."""
    if channel.kind == ChannelKind.WEBHOOK:
        token = new_token()
        channel.webhook_token_hash = hash_token(token)
        channel.save(update_fields=["webhook_token_hash", "updated_at"])
        return channel, {"token": token}
    if channel.kind == ChannelKind.FORM:
        channel.form_anchor = _secrets.token_urlsafe(16)
        channel.save(update_fields=["form_anchor", "updated_at"])
        return channel, {}
    raise BadRequest("Only a webhook token or a form address can be rotated.", code="NOTHING_TO_ROTATE")


def remove(channel: InboundChannel) -> None:
    """Deleted for good, so its stored secrets go with it. Its message log stays, without the channel."""
    channel.delete(soft=False)
