# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Channel input and output. Secrets are write-only: the output says only whether one is set."""

from django.conf import settings
from rest_framework import serializers

from plane.inbound.models import (
    ChannelKind,
    ImapSecurity,
    InboundChannel,
    InboundMessage,
    IntakeSuggestion,
    WebhookFormat,
)

KIND_FIELDS = {
    ChannelKind.IMAP: (
        "imap_host",
        "imap_port",
        "imap_security",
        "imap_username",
        "imap_password",
        "imap_folder",
        "imap_processed_folder",
        "poll_interval_seconds",
        "max_messages_per_poll",
        "max_message_bytes",
        "sender_hourly_limit",
    ),
    ChannelKind.WEBHOOK: ("webhook_format", "mailgun_signing_key", "max_message_bytes", "sender_hourly_limit"),
    ChannelKind.FORM: (
        "form_title",
        "form_description",
        "form_fields",
        "form_success_message",
        "form_min_fill_seconds",
        "form_hourly_limit_per_ip",
    ),
}
COMMON_FIELDS = ("name", "is_enabled", "ai_triage", "auto_apply_suggestions", "match_customers")


def max_message_bytes() -> int:
    return int(getattr(settings, "INBOUND_MAX_MESSAGE_BYTES", 25 * 1024 * 1024))


class StrictSerializer(serializers.Serializer):
    """Refuses keys it does not declare, so a misspelled field is an error instead of silently dropped."""

    def to_internal_value(self, data):
        if isinstance(data, dict):
            unknown = sorted(set(data) - set(self.fields))
            if unknown:
                raise serializers.ValidationError({key: ["Unknown field."] for key in unknown})
        return super().to_internal_value(data)


class ChannelInputSerializer(StrictSerializer):
    kind = serializers.ChoiceField(choices=ChannelKind.choices, required=False)
    name = serializers.CharField(max_length=255)
    is_enabled = serializers.BooleanField(required=False)
    ai_triage = serializers.BooleanField(required=False)
    auto_apply_suggestions = serializers.BooleanField(required=False)
    match_customers = serializers.BooleanField(required=False)
    max_messages_per_poll = serializers.IntegerField(min_value=1, max_value=100, required=False)
    max_message_bytes = serializers.IntegerField(min_value=1024, required=False)
    sender_hourly_limit = serializers.IntegerField(min_value=1, max_value=1000, required=False)

    imap_host = serializers.CharField(max_length=255, required=False)
    imap_port = serializers.IntegerField(min_value=1, max_value=65535, required=False)
    imap_security = serializers.ChoiceField(choices=ImapSecurity.choices, required=False)
    imap_username = serializers.CharField(max_length=255, required=False)
    imap_password = serializers.CharField(
        max_length=1024, required=False, allow_blank=True, write_only=True, trim_whitespace=False
    )
    imap_folder = serializers.CharField(max_length=255, required=False)
    imap_processed_folder = serializers.CharField(max_length=255, required=False, allow_blank=True)
    poll_interval_seconds = serializers.IntegerField(min_value=60, max_value=86400, required=False)

    webhook_format = serializers.ChoiceField(choices=WebhookFormat.choices, required=False)
    mailgun_signing_key = serializers.CharField(max_length=1024, required=False, allow_blank=True, write_only=True)

    form_title = serializers.CharField(max_length=255, required=False, allow_blank=True)
    form_description = serializers.CharField(max_length=5000, required=False, allow_blank=True)
    form_fields = serializers.JSONField(required=False)
    form_success_message = serializers.CharField(max_length=2000, required=False, allow_blank=True)
    form_min_fill_seconds = serializers.IntegerField(min_value=0, max_value=600, required=False)
    form_hourly_limit_per_ip = serializers.IntegerField(min_value=1, max_value=1000, required=False)

    def validate_max_message_bytes(self, value):
        cap = max_message_bytes()
        if value > cap:
            raise serializers.ValidationError(f"At most {cap} bytes on this server.")
        return value

    def validate_imap_host(self, value):
        value = value.strip()
        if not value or any(ch in value for ch in " /\\@:"):
            raise serializers.ValidationError("A host name or address, without a scheme or port.")
        return value

    def validate_imap_folder(self, value):
        return _folder(value)

    def validate_imap_processed_folder(self, value):
        return _folder(value) if value.strip() else ""


def _folder(value: str) -> str:
    value = value.strip()
    if any(ord(ch) < 32 for ch in value):
        raise serializers.ValidationError("A folder name cannot hold control characters.")
    return value


def channel_payload(channel: InboundChannel, *, ai_available: bool | None = None) -> dict:
    data = {
        "id": str(channel.id),
        "workspace_id": str(channel.workspace_id),
        "project_id": str(channel.project_id),
        "kind": channel.kind,
        "name": channel.name,
        "is_enabled": channel.is_enabled,
        "ai_triage": channel.ai_triage,
        "auto_apply_suggestions": channel.auto_apply_suggestions,
        "match_customers": channel.match_customers,
        "status": channel.status,
        "last_error": channel.last_error,
        "last_error_at": channel.last_error_at,
        "last_success_at": channel.last_success_at,
        "consecutive_failures": channel.consecutive_failures,
        "created_at": channel.created_at,
        "updated_at": channel.updated_at,
    }
    if channel.kind == ChannelKind.IMAP:
        data.update(
            {
                "imap_host": channel.imap_host,
                "imap_port": channel.imap_port,
                "imap_security": channel.imap_security,
                "imap_username": channel.imap_username,
                "has_password": channel.has_password,
                "imap_folder": channel.imap_folder,
                "imap_processed_folder": channel.imap_processed_folder,
                "poll_interval_seconds": channel.poll_interval_seconds,
                "next_poll_at": channel.next_poll_at,
                "max_messages_per_poll": channel.max_messages_per_poll,
                "max_message_bytes": channel.max_message_bytes,
                "sender_hourly_limit": channel.sender_hourly_limit,
            }
        )
    elif channel.kind == ChannelKind.WEBHOOK:
        data.update(
            {
                "webhook_format": channel.webhook_format,
                "has_token": channel.has_token,
                "has_signing_key": channel.has_signing_key,
                "webhook_path": f"/api/v1/inbound/email/{channel.id}/",
                "max_message_bytes": channel.max_message_bytes,
                "sender_hourly_limit": channel.sender_hourly_limit,
            }
        )
    else:
        data.update(
            {
                "form_anchor": channel.form_anchor,
                "form_path": f"/forms/{channel.form_anchor}" if channel.form_anchor else None,
                "form_title": channel.form_title,
                "form_description": channel.form_description,
                "form_fields": channel.form_fields,
                "form_success_message": channel.form_success_message,
                "form_min_fill_seconds": channel.form_min_fill_seconds,
                "form_hourly_limit_per_ip": channel.form_hourly_limit_per_ip,
            }
        )
    if ai_available is not None:
        data["ai_available"] = ai_available
    return data


def message_payload(row: InboundMessage) -> dict:
    return {
        "id": str(row.id),
        "channel_id": str(row.channel_id) if row.channel_id else None,
        "source": row.source,
        "message_id": row.message_id,
        "sender_email": row.sender_email,
        "sender_name": row.sender_name,
        "subject": row.subject,
        "result": row.result,
        "detail": row.detail,
        "attempts": row.attempts,
        "issue_id": str(row.issue_id) if row.issue_id else None,
        "comment_id": str(row.comment_id) if row.comment_id else None,
        "customer_id": str(row.customer_id) if row.customer_id else None,
        "customer_request_id": str(row.customer_request_id) if row.customer_request_id else None,
        "customer_match": row.customer_match,
        "created_at": row.created_at,
    }


def suggestion_payload(row: IntakeSuggestion) -> dict:
    duplicate = row.duplicate_of if row.duplicate_of_id else None
    return {
        "id": str(row.id),
        "issue_id": str(row.issue_id),
        "kind": row.kind,
        "label": {"id": str(row.label.id), "name": row.label.name, "color": row.label.color} if row.label_id else None,
        "priority": row.priority or None,
        "duplicate_of": (
            {
                "id": str(duplicate.id),
                "name": duplicate.name,
                "sequence_id": duplicate.sequence_id,
                "project_identifier": duplicate.project.identifier,
            }
            if duplicate is not None
            else None
        ),
        "reason": row.reason,
        "status": row.status,
        "auto_applied": row.auto_applied,
        "decided_by": str(row.decided_by_id) if row.decided_by_id else None,
        "decided_at": row.decided_at,
        "created_at": row.created_at,
    }
