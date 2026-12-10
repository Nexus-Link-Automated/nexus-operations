# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""The customer portal's tables.

Portal contacts are not Plane users: they have no `User` row, no workspace membership and no password. They sign in
with a single-use emailed link (`PortalLoginToken`) that opens a `PortalSession`, which only the portal's own
endpoints accept. Tokens and session keys are stored as SHA-256 hashes, never in the clear.

What a contact sees is decided here too: their customer's requests (`plane.nexus` `CustomerRequest`), and only the
comments that a `PortalComment` row makes visible on one of those requests. Plane's comment model is unchanged.
"""

import secrets
import uuid

from django.conf import settings
from django.db import models
from django.db.models import Q

from plane.db.models import BaseModel

_ALIVE = Q(deleted_at__isnull=True)


def new_portal_key() -> str:
    """The opaque part of a workspace's portal address: it names no workspace and can't be guessed."""
    return secrets.token_urlsafe(12)


class PortalSettings(BaseModel):
    """A workspace's portal: off until an admin turns it on. Turning it off ends every portal session at once."""

    workspace = models.OneToOneField("db.Workspace", on_delete=models.CASCADE, related_name="portal_settings")
    enabled = models.BooleanField(default=False)
    key = models.CharField(max_length=64, unique=True, default=new_portal_key)
    display_name = models.CharField(max_length=255, blank=True, default="")
    logo_url = models.TextField(blank=True, default="")
    # Requests contacts add get a work item here (in its intake when the project has one), so staff see them.
    intake_project = models.ForeignKey("db.Project", on_delete=models.SET_NULL, null=True, blank=True, related_name="+")

    class Meta:
        db_table = "portal_settings"


class PortalCustomer(BaseModel):
    """Whether one customer's contacts may sign in. Off by default, even when the workspace portal is on."""

    workspace = models.ForeignKey("db.Workspace", on_delete=models.CASCADE, related_name="portal_customers")
    customer = models.OneToOneField("nexus.Customer", on_delete=models.CASCADE, related_name="portal_access")
    enabled = models.BooleanField(default=False)

    class Meta:
        db_table = "portal_customers"


class PortalContact(BaseModel):
    """Someone at a customer who may sign in to the portal. One address belongs to one customer per workspace."""

    workspace = models.ForeignKey("db.Workspace", on_delete=models.CASCADE, related_name="portal_contacts")
    customer = models.ForeignKey("nexus.Customer", on_delete=models.CASCADE, related_name="portal_contacts")
    # Lower-cased on save; sign-in looks it up exactly.
    email = models.CharField(max_length=255)
    name = models.CharField(max_length=255)
    is_active = models.BooleanField(default=True)
    last_login_at = models.DateTimeField(null=True, blank=True)
    invited_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "portal_contacts"
        ordering = ("name", "created_at")
        constraints = [
            models.UniqueConstraint(fields=["workspace", "email"], condition=_ALIVE, name="portal_contact_unique_email")
        ]

    def save(self, *args, **kwargs):
        self.email = (self.email or "").strip().lower()
        super().save(*args, **kwargs)


class PortalLoginToken(models.Model):
    """A sign-in link: single use, short-lived, stored hashed."""

    id = models.UUIDField(default=uuid.uuid4, primary_key=True, editable=False)
    contact = models.ForeignKey(PortalContact, on_delete=models.CASCADE, related_name="login_tokens")
    token_hash = models.CharField(max_length=64, unique=True)
    created_at = models.DateTimeField(auto_now_add=True)
    expires_at = models.DateTimeField()
    used_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "portal_login_tokens"


class PortalSession(models.Model):
    """A signed-in contact. The cookie holds the key; this row holds its hash."""

    id = models.UUIDField(default=uuid.uuid4, primary_key=True, editable=False)
    contact = models.ForeignKey(PortalContact, on_delete=models.CASCADE, related_name="sessions")
    key_hash = models.CharField(max_length=64, unique=True)
    created_at = models.DateTimeField(auto_now_add=True)
    expires_at = models.DateTimeField()
    last_seen_at = models.DateTimeField(null=True, blank=True)
    user_agent = models.CharField(max_length=255, blank=True, default="")

    class Meta:
        db_table = "portal_sessions"


class PortalCommentSource(models.TextChoices):
    PORTAL = "portal", "Written in the portal"
    STAFF = "staff", "Reply to customer"


class PortalComment(models.Model):
    """Makes one work item comment visible on one customer request in the portal. Comments without a row are
    internal and never leave Plane."""

    id = models.UUIDField(default=uuid.uuid4, primary_key=True, editable=False)
    workspace = models.ForeignKey("db.Workspace", on_delete=models.CASCADE, related_name="portal_comments")
    customer_request = models.ForeignKey(
        "nexus.CustomerRequest", on_delete=models.CASCADE, related_name="portal_comments"
    )
    comment = models.OneToOneField("db.IssueComment", on_delete=models.CASCADE, related_name="portal_visibility")
    source = models.CharField(max_length=16, choices=PortalCommentSource.choices)
    # The contact who wrote it in the portal (the comment's actor is the portal bot), with their name as it was.
    contact = models.ForeignKey(
        PortalContact, on_delete=models.SET_NULL, null=True, blank=True, related_name="portal_comments"
    )
    author_name = models.CharField(max_length=255, blank=True, default="")
    # The staff member who chose "Reply to customer".
    marked_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True, related_name="+"
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "portal_comments"
        ordering = ("created_at",)


class PortalAttachment(models.Model):
    """A file a contact attached to a request in the portal. It is stored as an attachment of the request's work
    item (a `FileAsset`, within Plane's own type and size limits); only files with a row here are listed in the
    portal."""

    id = models.UUIDField(default=uuid.uuid4, primary_key=True, editable=False)
    workspace = models.ForeignKey("db.Workspace", on_delete=models.CASCADE, related_name="portal_attachments")
    customer_request = models.ForeignKey(
        "nexus.CustomerRequest", on_delete=models.CASCADE, related_name="portal_attachments"
    )
    asset = models.OneToOneField("db.FileAsset", on_delete=models.CASCADE, related_name="portal_attachment")
    contact = models.ForeignKey(
        PortalContact, on_delete=models.SET_NULL, null=True, blank=True, related_name="portal_attachments"
    )
    author_name = models.CharField(max_length=255, blank=True, default="")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "portal_attachments"
        ordering = ("created_at",)


class PortalRequestStatus(models.Model):
    """The portal status a request's contacts were last told about, so a change emails them once."""

    customer_request = models.OneToOneField(
        "nexus.CustomerRequest", on_delete=models.CASCADE, related_name="portal_status"
    )
    status = models.CharField(max_length=32)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "portal_request_statuses"


class PortalNoticeKind(models.TextChoices):
    REPLY = "reply", "Staff replied"
    STATUS = "status", "Status changed"


class PortalNotice(models.Model):
    """Something to email a contact about. Sent in digests, at most one email per contact per interval."""

    id = models.UUIDField(default=uuid.uuid4, primary_key=True, editable=False)
    contact = models.ForeignKey(PortalContact, on_delete=models.CASCADE, related_name="notices")
    customer_request = models.ForeignKey("nexus.CustomerRequest", on_delete=models.CASCADE, related_name="+")
    kind = models.CharField(max_length=16, choices=PortalNoticeKind.choices)
    # For a status change, the new status; for a reply, a short plain-text preview.
    detail = models.TextField(blank=True, default="")
    # For a reply, the share it is about: stopping the share (deleting the row) drops a notice not yet sent, and the
    # email quotes the comment as it is when it goes out (not at all once it is deleted).
    portal_comment = models.ForeignKey(
        PortalComment, on_delete=models.CASCADE, null=True, blank=True, related_name="notices"
    )
    created_at = models.DateTimeField(auto_now_add=True)
    sent_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "portal_notices"
        indexes = [
            models.Index(fields=["contact", "sent_at"], name="portal_notice_pending_idx"),
        ]
