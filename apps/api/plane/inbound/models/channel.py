# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""A project's inbound channel: an IMAP mailbox, an inbound-email webhook, or a public web form.

Secrets are never stored in the clear: the IMAP password and the Mailgun signing key are encrypted with the
instance's key (`plane.license.utils.encryption`), and the webhook token is kept only as a SHA-256 hash (it is shown
once, when it is made). None of them is ever returned by the API.
"""

from django.db import models

from plane.db.models import BaseModel

__all__ = [
    "ChannelKind",
    "ChannelStatus",
    "ImapSecurity",
    "InboundChannel",
    "WebhookFormat",
]


class ChannelKind(models.TextChoices):
    IMAP = "imap", "IMAP mailbox"
    WEBHOOK = "webhook", "Inbound email webhook"
    FORM = "form", "Web form"


class ChannelStatus(models.TextChoices):
    OK = "ok", "OK"
    ERROR = "error", "Error"
    NEW = "new", "Not used yet"


class ImapSecurity(models.TextChoices):
    # Plain-text IMAP is not offered: TLS is required.
    SSL = "ssl", "TLS (implicit, port 993)"
    STARTTLS = "starttls", "STARTTLS (port 143)"


class WebhookFormat(models.TextChoices):
    GENERIC = "generic", "Generic JSON"
    POSTMARK = "postmark", "Postmark inbound"
    MAILGUN = "mailgun", "Mailgun routes"


class InboundChannel(BaseModel):
    workspace = models.ForeignKey("db.Workspace", on_delete=models.CASCADE, related_name="inbound_channels")
    project = models.ForeignKey("db.Project", on_delete=models.CASCADE, related_name="inbound_channels")
    kind = models.CharField(max_length=16, choices=ChannelKind.choices)
    name = models.CharField(max_length=255)
    is_enabled = models.BooleanField(default=True)
    # AI triage: suggestions are made when the instance has an AI provider; applied only when this is on.
    ai_triage = models.BooleanField(default=True)
    auto_apply_suggestions = models.BooleanField(default=False)
    # Link the sender to a customer (exact email, else the email's domain) and open a customer request.
    match_customers = models.BooleanField(default=True)

    # Abuse limits (email channels).
    max_messages_per_poll = models.PositiveIntegerField(default=20)
    max_message_bytes = models.PositiveIntegerField(default=10 * 1024 * 1024)
    sender_hourly_limit = models.PositiveIntegerField(default=20)

    # IMAP.
    imap_host = models.CharField(max_length=255, blank=True, default="")
    imap_port = models.PositiveIntegerField(default=993)
    imap_security = models.CharField(max_length=16, choices=ImapSecurity.choices, default=ImapSecurity.SSL)
    imap_username = models.CharField(max_length=255, blank=True, default="")
    imap_password_encrypted = models.TextField(blank=True, default="")
    imap_folder = models.CharField(max_length=255, blank=True, default="INBOX")
    # Where handled messages go; empty: they stay in the folder, flagged \Seen.
    imap_processed_folder = models.CharField(max_length=255, blank=True, default="")
    poll_interval_seconds = models.PositiveIntegerField(default=300)

    # Webhook.
    webhook_format = models.CharField(max_length=16, choices=WebhookFormat.choices, default=WebhookFormat.GENERIC)
    webhook_token_hash = models.CharField(max_length=64, blank=True, default="", db_index=True)
    mailgun_signing_key_encrypted = models.TextField(blank=True, default="")

    # Web form.
    form_anchor = models.CharField(max_length=32, blank=True, null=True, unique=True)
    form_title = models.CharField(max_length=255, blank=True, default="")
    form_description = models.TextField(blank=True, default="")
    form_fields = models.JSONField(default=list, blank=True)
    form_success_message = models.TextField(blank=True, default="")
    form_min_fill_seconds = models.PositiveIntegerField(default=3)
    form_hourly_limit_per_ip = models.PositiveIntegerField(default=10)

    # Health, shown in the settings.
    status = models.CharField(max_length=16, choices=ChannelStatus.choices, default=ChannelStatus.NEW)
    last_error = models.TextField(blank=True, default="")
    last_error_at = models.DateTimeField(null=True, blank=True)
    last_success_at = models.DateTimeField(null=True, blank=True)
    consecutive_failures = models.PositiveIntegerField(default=0)
    next_poll_at = models.DateTimeField(null=True, blank=True)
    # A poll holds this lease so that two workers never read the same mailbox at once.
    poll_lease_until = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "inbound_channels"
        ordering = ("created_at",)
        indexes = [
            models.Index(fields=["kind", "is_enabled", "next_poll_at"], name="inbound_channel_due_idx"),
        ]

    def __str__(self):
        return f"{self.name} ({self.kind})"

    def save(self, *args, **kwargs):
        self.workspace_id = self.project.workspace_id
        super().save(*args, **kwargs)

    @property
    def has_password(self) -> bool:
        return bool(self.imap_password_encrypted)

    @property
    def has_token(self) -> bool:
        return bool(self.webhook_token_hash)

    @property
    def has_signing_key(self) -> bool:
        return bool(self.mailgun_signing_key_encrypted)
