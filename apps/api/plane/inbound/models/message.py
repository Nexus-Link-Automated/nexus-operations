# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""One email or form submission that reached a channel, and what was done with it.

The row is the dedupe key (a project never handles the same Message-ID twice) and the threading index: a reply whose
In-Reply-To or References names a stored Message-ID becomes a comment on that message's work item.
"""

from django.db import models
from django.db.models import Q

from plane.db.models import BaseModel

__all__ = ["CustomerMatch", "InboundMessage", "MessageResult", "MessageSource"]


class MessageSource(models.TextChoices):
    EMAIL = "email", "Email"
    FORM = "form", "Web form"


class MessageResult(models.TextChoices):
    CREATED = "created", "Intake item created"
    COMMENTED = "commented", "Added as a comment"
    AUTO_REPLY = "auto_reply", "Ignored: automatic reply"
    RATE_LIMITED = "rate_limited", "Ignored: sender over the hourly limit"
    TOO_LARGE = "too_large", "Ignored: too large"
    NO_SENDER = "no_sender", "Ignored: no sender address"
    FAILED = "failed", "Failed"


class CustomerMatch(models.TextChoices):
    EMAIL = "email", "By email"
    DOMAIN = "domain", "By domain"
    AMBIGUOUS = "ambiguous", "More than one customer has that domain"
    NONE = "none", "No customer"


class InboundMessage(BaseModel):
    workspace = models.ForeignKey("db.Workspace", on_delete=models.CASCADE, related_name="inbound_messages")
    project = models.ForeignKey("db.Project", on_delete=models.CASCADE, related_name="inbound_messages")
    channel = models.ForeignKey(
        "inbound.InboundChannel", on_delete=models.SET_NULL, null=True, blank=True, related_name="messages"
    )
    source = models.CharField(max_length=16, choices=MessageSource.choices, default=MessageSource.EMAIL)
    # Normalised (no angle brackets, lower case); empty for form submissions.
    message_id = models.CharField(max_length=998, blank=True, default="")
    sender_email = models.CharField(max_length=320, blank=True, default="")
    sender_name = models.CharField(max_length=255, blank=True, default="")
    subject = models.CharField(max_length=255, blank=True, default="")
    result = models.CharField(max_length=16, choices=MessageResult.choices)
    detail = models.TextField(blank=True, default="")
    attempts = models.PositiveIntegerField(default=1)
    issue = models.ForeignKey(
        "db.Issue", on_delete=models.SET_NULL, null=True, blank=True, related_name="inbound_messages"
    )
    intake_issue = models.ForeignKey(
        "db.IntakeIssue", on_delete=models.SET_NULL, null=True, blank=True, related_name="inbound_messages"
    )
    comment = models.ForeignKey(
        "db.IssueComment", on_delete=models.SET_NULL, null=True, blank=True, related_name="inbound_messages"
    )
    customer = models.ForeignKey(
        "nexus.Customer", on_delete=models.SET_NULL, null=True, blank=True, related_name="inbound_messages"
    )
    customer_request = models.ForeignKey(
        "nexus.CustomerRequest", on_delete=models.SET_NULL, null=True, blank=True, related_name="inbound_messages"
    )
    customer_match = models.CharField(max_length=16, choices=CustomerMatch.choices, blank=True, default="")

    class Meta:
        db_table = "inbound_messages"
        ordering = ("-created_at",)
        constraints = [
            models.UniqueConstraint(
                fields=["project", "message_id"],
                condition=Q(deleted_at__isnull=True) & ~Q(message_id=""),
                name="inbound_message_unique_message_id",
            ),
        ]
        indexes = [
            models.Index(fields=["project", "sender_email", "created_at"], name="inbound_message_sender_idx"),
            models.Index(fields=["channel", "created_at"], name="inbound_message_channel_idx"),
        ]
