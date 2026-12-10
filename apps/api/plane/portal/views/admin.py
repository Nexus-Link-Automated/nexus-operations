# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Staff endpoints for the portal, on the public API (personal access tokens, for MCP and agents) and, through
`session_view`, on the web app's routes, as `plane.nexus` does.

- Workspace portal settings: admins and members read, admins change.
- A customer's portal and its contacts: admins and members (the people who manage customers); guests never.
- "Reply to customer" on a work item comment: see `services.can_reply_to_customer`.
"""

from django.core.cache import cache
from django.core.validators import URLValidator, validate_email
from django.core.exceptions import ValidationError
from django.db import IntegrityError, transaction
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework import status
from rest_framework.response import Response

from plane.api.views.issue import visible_issue_q
from plane.db.models import Issue, IssueComment, Project
from plane.license.utils.instance_value import get_email_configuration
from plane.nexus.models import Customer
from plane.nexus.views.base import NexusAPIView
from plane.portal.auth import (
    digest,
    end_sessions,
    invite_allowed_for_workspace,
    issue_login_token,
    link_allowed_for_email,
)
from plane.portal.models import PortalComment, PortalContact, PortalCustomer, PortalSettings
from plane.portal.services import (
    PortalError,
    can_reply_to_customer,
    portal_requests_for_issue,
    portal_url,
    record_statuses,
    reply_to_customer,
    settings_for,
)
from plane.portal.tasks import login_link_email, send_portal_email
from plane.utils.permissions import WorkSpaceAdminPermission, WorkspaceOwnerPermission

MAX_NAME = 255
MAX_LOGO_URL = 1000
INVITE_COOLDOWN_SECONDS = 60


def _iso(value):
    return value.isoformat() if value else None


def contact_data(contact: PortalContact) -> dict:
    return {
        "id": str(contact.id),
        "customer_id": str(contact.customer_id),
        "email": contact.email,
        "name": contact.name,
        "is_active": contact.is_active,
        "last_login_at": _iso(contact.last_login_at),
        "invited_at": _iso(contact.invited_at),
        "created_at": _iso(contact.created_at),
    }


def settings_data(portal: PortalSettings) -> dict:
    return {
        "enabled": portal.enabled,
        "display_name": portal.display_name,
        "logo_url": portal.logo_url,
        "intake_project_id": str(portal.intake_project_id) if portal.intake_project_id else None,
        "portal_url": portal_url(portal),
        "email_configured": bool(get_email_configuration()[0]),
    }


class PortalAdminView(NexusAPIView):
    permission_classes = [WorkSpaceAdminPermission]

    def handle_exception(self, exc):
        if isinstance(exc, PortalError):
            return Response(exc.body(), status=exc.http_status)
        return super().handle_exception(exc)

    def body(self) -> dict:
        return self.request.data if isinstance(self.request.data, dict) else {}

    def portal(self) -> PortalSettings:
        return settings_for(self.get_workspace())

    def get_customer(self, customer_id) -> Customer:
        return get_object_or_404(Customer, pk=customer_id, workspace__slug=self.workspace_slug)


# --------------------------------------------------------------------------- workspace settings


class PortalSettingsAPIEndpoint(PortalAdminView):
    def get_permissions(self):
        if self.request.method in ("GET", "HEAD", "OPTIONS"):
            return [WorkSpaceAdminPermission()]
        return [WorkspaceOwnerPermission()]

    def get(self, request, slug):
        return Response(settings_data(self.portal()))

    def patch(self, request, slug):
        portal = self.portal()
        body = self.body()
        changed = []
        if "enabled" in body:
            if not isinstance(body["enabled"], bool):
                return self.error("enabled must be true or false.")
            portal.enabled = body["enabled"]
            changed.append("enabled")
        if "display_name" in body:
            name = body["display_name"] if body["display_name"] is not None else ""
            if not isinstance(name, str) or len(name.strip()) > MAX_NAME:
                return self.error(f"display_name must be text of at most {MAX_NAME} characters.")
            portal.display_name = name.strip()
            changed.append("display_name")
        if "logo_url" in body:
            logo = body["logo_url"] if body["logo_url"] is not None else ""
            if not isinstance(logo, str) or len(logo) > MAX_LOGO_URL:
                return self.error("logo_url must be an https URL.")
            logo = logo.strip()
            if logo:
                try:
                    URLValidator(schemes=["https"])(logo)
                except ValidationError:
                    return self.error("logo_url must be an https URL.", "INVALID_LOGO_URL")
            portal.logo_url = logo
            changed.append("logo_url")
        if "intake_project_id" in body:
            project_id = body["intake_project_id"]
            if project_id in (None, ""):
                portal.intake_project = None
            else:
                project = Project.objects.filter(
                    pk=project_id if _is_uuid(project_id) else None,
                    workspace=portal.workspace,
                    archived_at__isnull=True,
                ).first()
                if project is None:
                    return self.error("Project not found in this workspace.", "PROJECT_NOT_FOUND", 404)
                portal.intake_project = project
            changed.append("intake_project")
        if changed:
            with transaction.atomic():
                portal.save()
                if not portal.enabled:
                    # Turning the portal off signs every contact out at once.
                    end_sessions(workspace=portal.workspace)
        return Response(settings_data(portal))


def _is_uuid(value) -> bool:
    import uuid

    try:
        uuid.UUID(str(value))
        return True
    except ValueError:
        return False


# --------------------------------------------------------------------------- a customer's portal


class CustomerPortalAPIEndpoint(PortalAdminView):
    def data(self, customer) -> dict:
        portal = self.portal()
        access = PortalCustomer.objects.filter(customer=customer).first()
        contacts = PortalContact.objects.filter(customer=customer)
        return {
            "customer_id": str(customer.id),
            "enabled": bool(access and access.enabled),
            "workspace_enabled": portal.enabled,
            "portal_url": portal_url(portal),
            "contacts": [contact_data(c) for c in contacts],
        }

    def get(self, request, slug, customer_id):
        return Response(self.data(self.get_customer(customer_id)))

    def patch(self, request, slug, customer_id):
        customer = self.get_customer(customer_id)
        enabled = self.body().get("enabled")
        if not isinstance(enabled, bool):
            return self.error("enabled must be true or false.")
        with transaction.atomic():
            access, _ = PortalCustomer.objects.get_or_create(
                customer=customer, defaults={"workspace_id": customer.workspace_id}
            )
            was_enabled = access.enabled
            access.enabled = enabled
            access.save()
            if enabled and not was_enabled:
                record_statuses(customer)
            if not enabled:
                end_sessions(customer=customer)
        return Response(self.data(customer))


class PortalContactListAPIEndpoint(PortalAdminView):
    def get(self, request, slug, customer_id):
        customer = self.get_customer(customer_id)
        return Response([contact_data(c) for c in PortalContact.objects.filter(customer=customer)])

    def post(self, request, slug, customer_id):
        customer = self.get_customer(customer_id)
        body = self.body()
        email = body.get("email")
        name = body.get("name")
        if not isinstance(email, str) or not email.strip():
            return self.error("email is required.")
        email = email.strip().lower()
        try:
            validate_email(email)
        except ValidationError:
            return self.error("email is not a valid address.", "INVALID_EMAIL")
        if name is not None and not isinstance(name, str):
            return self.error("name must be text.")
        name = (name or "").strip() or email.split("@")[0]
        if len(name) > MAX_NAME or len(email) > MAX_NAME:
            return self.error(f"name and email are at most {MAX_NAME} characters.")
        if PortalContact.objects.filter(workspace_id=customer.workspace_id, email=email).exists():
            return self.error(
                "This address is already a portal contact in this workspace.",
                "CONTACT_EXISTS",
                status.HTTP_409_CONFLICT,
            )
        invite = body.get("invite") is True
        if invite:
            # The same checks and limits as the invite endpoint, before anything is saved: removing and re-adding
            # an address must not be a way round them.
            problem = invite_problem(self.portal(), customer.id, email)
            if problem is not None:
                return self.error(*problem)
        try:
            with transaction.atomic():
                contact = PortalContact.objects.create(
                    workspace_id=customer.workspace_id, customer=customer, email=email, name=name
                )
        except IntegrityError:
            return self.error(
                "This address is already a portal contact in this workspace.",
                "CONTACT_EXISTS",
                status.HTTP_409_CONFLICT,
            )
        if invite:
            send_invite(contact)
        return Response(contact_data(contact), status=status.HTTP_201_CREATED)


class PortalContactDetailAPIEndpoint(PortalAdminView):
    def get_contact(self, customer_id, contact_id) -> PortalContact:
        customer = self.get_customer(customer_id)
        return get_object_or_404(PortalContact, pk=contact_id, customer=customer)

    def get(self, request, slug, customer_id, contact_id):
        return Response(contact_data(self.get_contact(customer_id, contact_id)))

    def patch(self, request, slug, customer_id, contact_id):
        contact = self.get_contact(customer_id, contact_id)
        body = self.body()
        if "email" in body and str(body["email"]).strip().lower() != contact.email:
            return self.error("A contact's email can't change: remove the contact and add the new address.")
        if "name" in body:
            name = body["name"]
            if not isinstance(name, str) or not name.strip() or len(name.strip()) > MAX_NAME:
                return self.error(f"name must be text of 1 to {MAX_NAME} characters.")
            contact.name = name.strip()
        if "is_active" in body:
            if not isinstance(body["is_active"], bool):
                return self.error("is_active must be true or false.")
            contact.is_active = body["is_active"]
        with transaction.atomic():
            contact.save()
            if not contact.is_active:
                end_sessions([contact])
        return Response(contact_data(contact))

    def delete(self, request, slug, customer_id, contact_id):
        contact = self.get_contact(customer_id, contact_id)
        with transaction.atomic():
            end_sessions([contact])
            # Their comments stay, with the name they had (`PortalComment.author_name`).
            contact.delete(soft=False)
        return Response(status=status.HTTP_204_NO_CONTENT)


def invite_problem(portal: PortalSettings, customer_id, email: str, contact_active: bool = True):
    """Why an invite to `email` can't go out now, as (message, code, status), or None. Counts the invite against
    the per-address and per-workspace limits when it can."""
    if not portal.enabled:
        return "Turn the workspace portal on first.", "PORTAL_DISABLED", status.HTTP_409_CONFLICT
    if not PortalCustomer.objects.filter(customer_id=customer_id, enabled=True).exists():
        return "Turn the portal on for this customer first.", "CUSTOMER_DISABLED", status.HTTP_409_CONFLICT
    if not contact_active:
        return "This contact is deactivated.", "CONTACT_INACTIVE", status.HTTP_409_CONFLICT
    if not get_email_configuration()[0]:
        return "Email is not set up on this instance.", "EMAIL_NOT_CONFIGURED", status.HTTP_409_CONFLICT
    if portal_url(portal) is None:
        return "Plane's web address (WEB_URL) is not set, so no link can be made.", "NO_BASE_URL", 409
    # Per address, not per contact row: removing and re-adding a contact doesn't reset it.
    if not cache.add(f"portal:invite:{digest(email)}", 1, timeout=INVITE_COOLDOWN_SECONDS):
        return "An invite was just sent; wait a minute.", "INVITE_TOO_SOON", status.HTTP_429_TOO_MANY_REQUESTS
    if not link_allowed_for_email(email):
        return (
            "This address was sent several sign-in emails recently; try again later.",
            "INVITE_TOO_SOON",
            status.HTTP_429_TOO_MANY_REQUESTS,
        )
    if not invite_allowed_for_workspace(portal.workspace_id):
        return (
            "This workspace has sent as many invites as it can this hour; try again later.",
            "INVITE_LIMIT",
            status.HTTP_429_TOO_MANY_REQUESTS,
        )
    return None


def send_invite(contact: PortalContact) -> None:
    portal = PortalSettings.objects.select_related("workspace").get(workspace_id=contact.workspace_id)
    url = portal_url(portal)
    if url is None:
        raise PortalError("Plane's web address (WEB_URL) is not set, so no link can be made.", "NO_BASE_URL", 409)
    token = issue_login_token(contact)
    PortalContact.objects.filter(pk=contact.pk).update(invited_at=timezone.now())
    contact.invited_at = timezone.now()
    subject, text, html = login_link_email(contact, portal, f"{url}verify#token={token}", invite=True)
    to = contact.email
    transaction.on_commit(lambda: send_portal_email.delay(to, subject, text, html))


class PortalContactInviteAPIEndpoint(PortalContactDetailAPIEndpoint):
    def post(self, request, slug, customer_id, contact_id):
        contact = self.get_contact(customer_id, contact_id)
        problem = invite_problem(self.portal(), customer_id, contact.email, contact.is_active)
        if problem is not None:
            return self.error(*problem)
        send_invite(contact)
        return Response(contact_data(contact))


# --------------------------------------------------------------------------- reply to customer


class WorkItemPortalBase(PortalAdminView):
    def get_issue(self, project_id, issue_id) -> Issue:
        return get_object_or_404(
            Issue.objects.filter(visible_issue_q(self.request.user)),
            pk=issue_id,
            project_id=project_id,
            workspace__slug=self.workspace_slug,
        )


class WorkItemPortalAPIEndpoint(WorkItemPortalBase):
    """The portal side of a work item: the portal requests it's linked through, and which comments their contacts
    see. Empty when none of its customers has the portal on."""

    def get(self, request, slug, project_id, issue_id):
        issue = self.get_issue(project_id, issue_id)
        requests = list(portal_requests_for_issue(issue))
        shared = PortalComment.objects.filter(comment__issue=issue, comment__deleted_at__isnull=True).select_related(
            "customer_request"
        )
        return Response(
            {
                "can_reply": bool(requests) and can_reply_to_customer(request.user, issue),
                "requests": [
                    {
                        "id": str(r.id),
                        "name": r.name,
                        "customer_id": str(r.customer_id),
                        "customer_name": r.customer.name,
                    }
                    for r in requests
                ],
                "comments": [
                    {
                        "comment_id": str(row.comment_id),
                        "customer_request_id": str(row.customer_request_id),
                        "customer_request_name": row.customer_request.name,
                        "source": row.source,
                        "author_name": row.author_name,
                    }
                    for row in shared
                ],
            }
        )


class WorkItemCommentPortalAPIEndpoint(WorkItemPortalBase):
    def comment(self, issue, comment_id) -> IssueComment:
        return get_object_or_404(IssueComment.objects.select_related("actor"), pk=comment_id, issue=issue)

    def post(self, request, slug, project_id, issue_id, comment_id):
        issue = self.get_issue(project_id, issue_id)
        comment = self.comment(issue, comment_id)
        if not can_reply_to_customer(request.user, issue, comment):
            return self.error(
                "Only project members can reply to a customer, and only project admins with someone else's comment.",
                "FORBIDDEN",
                status.HTTP_403_FORBIDDEN,
            )
        request_id = self.body().get("customer_request_id")
        target = portal_requests_for_issue(issue).filter(pk=request_id if _is_uuid(request_id) else None).first()
        if target is None:
            return self.error(
                "customer_request_id must be a request this work item is linked through, of a customer with the "
                "portal on.",
                "REQUEST_NOT_FOUND",
                status.HTTP_404_NOT_FOUND,
            )
        visibility = reply_to_customer(request.user, comment, target)
        return Response(
            {
                "comment_id": str(comment.id),
                "customer_request_id": str(target.id),
                "customer_request_name": target.name,
                "source": visibility.source,
                "author_name": visibility.author_name,
            },
            status=status.HTTP_201_CREATED,
        )

    def delete(self, request, slug, project_id, issue_id, comment_id):
        issue = self.get_issue(project_id, issue_id)
        comment = self.comment(issue, comment_id)
        if not can_reply_to_customer(request.user, issue, comment):
            return self.error("You can't change who sees this comment.", "FORBIDDEN", status.HTTP_403_FORBIDDEN)
        deleted, _ = PortalComment.objects.filter(comment=comment, source="staff").delete()
        if not deleted:
            return self.error("This comment is not shared by staff.", "NOT_SHARED", status.HTTP_404_NOT_FOUND)
        return Response(status=status.HTTP_204_NO_CONTENT)
