# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""What the portal does, whichever endpoint asks: requests and comments by contacts, "Reply to customer" by staff,
and the emails contacts get about their requests.

Everything a contact writes is authored in Plane by the workspace's portal bot (`plane.portal.bot`), with the contact
kept in `PortalComment`. Staff hear about it through Plane's normal comment notifications.
"""

import json
import uuid
from dataclasses import dataclass

from crum import impersonate
from django.conf import settings
from django.core.exceptions import ImproperlyConfigured
from django.core.serializers.json import DjangoJSONEncoder
from django.db import IntegrityError, transaction
from django.utils import timezone

from plane.app.permissions import ROLE
from plane.bgtasks.issue_activities_task import issue_activity
from plane.db.models import (
    FileAsset,
    Intake,
    IntakeIssue,
    Issue,
    IssueAssignee,
    IssueComment,
    IssueSubscriber,
    Project,
    ProjectMember,
    State,
    WorkspaceMember,
)
from plane.db.models.state import StateGroup
from plane.nexus.models import CustomerRequest, CustomerWorkItem
from plane.portal.bot import portal_bot
from plane.portal.content import preview, text_to_html
from plane.portal.models import (
    PortalAttachment,
    PortalComment,
    PortalCommentSource,
    PortalContact,
    PortalCustomer,
    PortalNotice,
    PortalNoticeKind,
    PortalRequestStatus,
    PortalSettings,
)
from plane.portal.status import RECEIVED, request_statuses
from plane.utils.host import base_host


class PortalError(Exception):
    def __init__(self, message: str, code: str, http_status: int = 400):
        super().__init__(message)
        self.message = message
        self.code = code
        self.http_status = http_status

    def body(self) -> dict:
        return {"error": self.message, "code": self.code}


# --------------------------------------------------------------------------- addresses


def portal_base_url() -> str | None:
    """The space app's address, where portals live; None when Plane has no base URL configured."""
    try:
        return base_host(request=None, is_space=True).rstrip("/")
    except ImproperlyConfigured:
        return None


def portal_url(portal: PortalSettings) -> str | None:
    base = portal_base_url()
    return f"{base}/portal/{portal.key}/" if base else None


def settings_for(workspace) -> PortalSettings:
    portal, _ = PortalSettings.objects.get_or_create(workspace=workspace)
    return portal


def customer_portal_enabled(customer_id) -> bool:
    return PortalCustomer.objects.filter(customer_id=customer_id, enabled=True).exists()


# --------------------------------------------------------------------------- what a contact can reach


def contact_requests(contact: PortalContact):
    """Every request of the contact's own customer, and nothing else."""
    return CustomerRequest.objects.filter(customer_id=contact.customer_id, workspace_id=contact.workspace_id)


def contact_request(contact: PortalContact, request_id) -> CustomerRequest:
    """One of the contact's customer's requests; any other id (another customer's, another workspace's, made up)
    is the same 404."""
    found = contact_requests(contact).filter(pk=request_id).first()
    if found is None:
        raise PortalError("Request not found.", "REQUEST_NOT_FOUND", 404)
    return found


def visible_comments(customer_request: CustomerRequest):
    """The comments a request's contacts may read: marked visible for this request, on a work item still linked to
    it, and not deleted."""
    linked = CustomerWorkItem.objects.filter(customer_request=customer_request).values("issue_id")
    return (
        PortalComment.objects.filter(
            customer_request=customer_request,
            comment__deleted_at__isnull=True,
            comment__issue__deleted_at__isnull=True,
            comment__issue_id__in=linked,
        )
        .select_related("comment")
        .order_by("comment__created_at")
    )


def primary_work_item(customer_request: CustomerRequest) -> Issue | None:
    """The work item a contact's comments go to: the request's first linked work item that still exists."""
    link = (
        CustomerWorkItem.objects.filter(customer_request=customer_request, issue__deleted_at__isnull=True)
        .filter(issue__project__archived_at__isnull=True, issue__project__deleted_at__isnull=True)
        .select_related("issue")
        .order_by("created_at")
        .first()
    )
    return link.issue if link else None


# --------------------------------------------------------------------------- contacts write


@dataclass
class NewRequest:
    customer_request: CustomerRequest
    work_item: Issue | None


def create_request(contact: PortalContact, portal: PortalSettings, title: str, description: str) -> NewRequest:
    """A request for the contact's customer, plus a work item in the portal's intake project when one is set."""
    bot = portal_bot(contact.workspace)
    description_html = text_to_html(description)
    with impersonate(bot), transaction.atomic():
        customer_request = CustomerRequest.objects.create(
            workspace_id=contact.workspace_id,
            customer_id=contact.customer_id,
            name=title,
            description_html=description_html,
        )
        project = _intake_project(portal)
        issue = _create_work_item(project, bot, contact, title, description_html) if project else None
        if issue is not None:
            CustomerWorkItem.objects.create(
                workspace_id=contact.workspace_id,
                customer_id=contact.customer_id,
                customer_request=customer_request,
                issue=issue,
            )
        PortalRequestStatus.objects.create(customer_request=customer_request, status=RECEIVED)
    return NewRequest(customer_request, issue)


def _intake_project(portal: PortalSettings) -> Project | None:
    if portal.intake_project_id is None:
        return None
    return Project.objects.filter(
        pk=portal.intake_project_id, workspace_id=portal.workspace_id, archived_at__isnull=True
    ).first()


def _create_work_item(project: Project, bot, contact: PortalContact, title: str, description_html: str) -> Issue:
    """In the project's intake when it has one, else in its default state; the project lead and default assignee
    follow it, so a contact's later comments reach someone."""
    intake = Intake.objects.filter(project=project).first() if project.intake_view else None
    if project.intake_view and intake is None:
        from plane.api.views.intake import ensure_default_intake

        intake = ensure_default_intake(project)
    if intake is not None:
        state = State.triage_objects.filter(project=project).first() or State.objects.create(
            name="Triage",
            group=StateGroup.TRIAGE.value,
            project=project,
            workspace_id=project.workspace_id,
            color="#4E5355",
            sequence=65000,
            default=False,
        )
        issue = Issue.objects.create(
            name=title, description_html=description_html, project=project, state=state, priority="none"
        )
        IntakeIssue.objects.create(
            intake=intake,
            project=project,
            issue=issue,
            source="IN_APP",
            source_email=contact.email,
            external_source="portal",
            external_id=str(contact.pk),
        )
    else:
        issue = Issue.objects.create(name=title, description_html=description_html, project=project, priority="none")
        if project.default_assignee_id and _is_project_member(project, project.default_assignee_id):
            IssueAssignee.objects.create(
                issue=issue, assignee_id=project.default_assignee_id, project=project, workspace_id=project.workspace_id
            )
    for user_id in {project.project_lead_id, project.default_assignee_id} - {None}:
        if _is_project_member(project, user_id):
            IssueSubscriber.objects.get_or_create(project=project, issue=issue, subscriber_id=user_id)
    data = {"name": title, "description_html": description_html}
    transaction.on_commit(
        lambda: issue_activity.delay(
            type="issue.activity.created",
            requested_data=json.dumps(data, cls=DjangoJSONEncoder),
            actor_id=str(bot.id),
            issue_id=str(issue.id),
            project_id=str(project.id),
            current_instance=None,
            epoch=int(timezone.now().timestamp()),
            subscriber=False,
            notification=True,
            origin=portal_base_url(),
        )
    )
    return issue


def _is_project_member(project, user_id) -> bool:
    return ProjectMember.objects.filter(
        project=project, member_id=user_id, is_active=True, role__gte=ROLE.MEMBER.value
    ).exists()


def add_contact_comment(contact: PortalContact, customer_request: CustomerRequest, text: str) -> PortalComment:
    """A contact's comment, on the request's first work item, authored by the portal bot and visible in the portal."""
    issue = primary_work_item(customer_request)
    if issue is None:
        raise PortalError("Comments open once the team has picked up this request.", "NO_WORK_ITEM", http_status=409)
    bot = portal_bot(contact.workspace)
    comment_html = text_to_html(text)
    with impersonate(bot), transaction.atomic():
        comment = IssueComment.objects.create(
            issue=issue,
            project_id=issue.project_id,
            workspace_id=issue.workspace_id,
            actor=bot,
            comment_html=comment_html,
            # INTERNAL: Plane's own "public" (EXTERNAL) comments show on published project boards. The portal decides
            # its own visibility through PortalComment.
            access="INTERNAL",
            external_source="portal",
            external_id=str(contact.pk),
        )
        visibility = PortalComment.objects.create(
            workspace_id=contact.workspace_id,
            customer_request=customer_request,
            comment=comment,
            source=PortalCommentSource.PORTAL,
            contact=contact,
            author_name=contact.name,
        )
        data = {"id": str(comment.id), "comment_html": comment_html}
        transaction.on_commit(
            lambda: issue_activity.delay(
                type="comment.activity.created",
                requested_data=json.dumps(data, cls=DjangoJSONEncoder),
                actor_id=str(bot.id),
                issue_id=str(issue.id),
                project_id=str(issue.project_id),
                current_instance=None,
                epoch=int(timezone.now().timestamp()),
                subscriber=False,
                notification=True,
                origin=portal_base_url(),
            )
        )
    return visibility


# --------------------------------------------------------------------------- attachments

MAX_ATTACHMENTS_PER_REQUEST = 20


def visible_attachments(customer_request: CustomerRequest):
    """Files contacts attached to the request, once uploaded, while their work item and the file still exist."""
    return PortalAttachment.objects.filter(
        customer_request=customer_request,
        asset__is_uploaded=True,
        asset__deleted_at__isnull=True,
        asset__issue__deleted_at__isnull=True,
    ).select_related("asset")


def start_attachment(contact: PortalContact, customer_request: CustomerRequest, name, file_type, size, request):
    """A new attachment of the request's work item, with the same type and size limits as any work item
    attachment, and a presigned upload for it. Returns (attachment, upload data)."""
    from plane.settings.storage import S3Storage
    from plane.utils.path_validator import sanitize_filename

    issue = primary_work_item(customer_request)
    if issue is None:
        raise PortalError("Files can be added once the team has picked up this request.", "NO_WORK_ITEM", 409)
    if not isinstance(file_type, str) or file_type not in settings.ATTACHMENT_MIME_TYPES:
        raise PortalError("This type of file can't be attached.", "INVALID_FILE_TYPE")
    try:
        size = int(size)
    except (TypeError, ValueError):
        raise PortalError("size must be the file's size in bytes.", "INVALID_FILE_SIZE")
    if size <= 0 or size > settings.FILE_SIZE_LIMIT:
        raise PortalError(
            f"Files are at most {settings.FILE_SIZE_LIMIT // (1024 * 1024)} MB.", "FILE_TOO_LARGE", http_status=400
        )
    if PortalAttachment.objects.filter(customer_request=customer_request).count() >= MAX_ATTACHMENTS_PER_REQUEST:
        raise PortalError("This request has as many files as it can hold.", "TOO_MANY_FILES", 409)
    name = _short_filename(sanitize_filename(name if isinstance(name, str) else "") or "unnamed")
    bot = portal_bot(contact.workspace)
    with impersonate(bot), transaction.atomic():
        asset = FileAsset.objects.create(
            attributes={"name": name, "type": file_type, "size": size},
            asset=f"{issue.workspace_id}/{uuid.uuid4().hex}-{name}",
            size=size,
            workspace_id=issue.workspace_id,
            project_id=issue.project_id,
            issue=issue,
            entity_type=FileAsset.EntityTypeContext.ISSUE_ATTACHMENT,
        )
        attachment = PortalAttachment.objects.create(
            workspace_id=contact.workspace_id,
            customer_request=customer_request,
            asset=asset,
            contact=contact,
            author_name=contact.name,
        )
    upload = S3Storage(request=request).generate_presigned_post(
        object_name=asset.asset.name, file_type=file_type, file_size=size
    )
    if not upload:
        # No upload address: drop the half-made file rather than leave a placeholder that counts against the limit.
        attachment.delete()
        asset.delete(soft=False)
        raise PortalError("Files can't be added right now. Try again later.", "UPLOAD_UNAVAILABLE", 503)
    return attachment, upload


MAX_FILENAME = 200


def _short_filename(name: str) -> str:
    """At most MAX_FILENAME characters, keeping a short extension: the name is part of the storage key, which has
    its own length limit."""
    if len(name) <= MAX_FILENAME:
        return name
    stem, dot, extension = name.rpartition(".")
    if not dot or not stem or len(extension) > 16:
        return name[:MAX_FILENAME]
    return f"{stem[: MAX_FILENAME - len(extension) - 1]}.{extension}"


def finish_attachment(contact: PortalContact, customer_request: CustomerRequest, attachment_id) -> PortalAttachment:
    """The upload is done: the file shows on the work item (with its activity) and in the portal."""
    from plane.bgtasks.storage_metadata_task import get_asset_object_metadata

    attachment = (
        PortalAttachment.objects.filter(pk=attachment_id, customer_request=customer_request, contact=contact)
        .select_related("asset")
        .first()
    )
    if attachment is None or attachment.asset.deleted_at is not None:
        raise PortalError("File not found.", "FILE_NOT_FOUND", 404)
    asset = attachment.asset
    if asset.is_uploaded:
        return attachment
    bot = portal_bot(contact.workspace)
    with impersonate(bot), transaction.atomic():
        asset.is_uploaded = True
        asset.save(update_fields=["is_uploaded", "updated_at", "updated_by"])
        data = {"id": str(asset.id), "attributes": asset.attributes, "asset": asset.asset.name}
        issue_id, project_id, asset_id = str(asset.issue_id), str(asset.project_id), str(asset.id)
        transaction.on_commit(
            lambda: (
                issue_activity.delay(
                    type="attachment.activity.created",
                    requested_data=None,
                    actor_id=str(bot.id),
                    issue_id=issue_id,
                    project_id=project_id,
                    current_instance=json.dumps(data, cls=DjangoJSONEncoder),
                    epoch=int(timezone.now().timestamp()),
                    subscriber=False,
                    notification=True,
                    origin=portal_base_url(),
                ),
                get_asset_object_metadata.delay(asset_id),
            )
        )
    return attachment


def attachment_download_url(customer_request: CustomerRequest, attachment_id, request) -> str:
    from plane.settings.storage import S3Storage

    attachment = visible_attachments(customer_request).filter(pk=attachment_id).first()
    if attachment is None:
        raise PortalError("File not found.", "FILE_NOT_FOUND", 404)
    url = S3Storage(request=request).generate_presigned_url(
        object_name=attachment.asset.asset.name,
        disposition="attachment",
        filename=attachment.asset.attributes.get("name"),
    )
    if not url:
        raise PortalError("The file can't be fetched right now. Try again later.", "FILE_UNAVAILABLE", 503)
    return url


# --------------------------------------------------------------------------- staff: reply to customer


def portal_requests_for_issue(issue: Issue):
    """The requests a work item is linked through whose customer has the portal on (in a workspace whose portal is
    on): where a "Reply to customer" can go."""
    if not PortalSettings.objects.filter(workspace_id=issue.workspace_id, enabled=True).exists():
        return CustomerRequest.objects.none()
    return (
        CustomerRequest.objects.filter(
            work_item_links__issue=issue,
            work_item_links__deleted_at__isnull=True,
            customer__portal_access__enabled=True,
            customer__deleted_at__isnull=True,
            workspace_id=issue.workspace_id,
        )
        .select_related("customer")
        .distinct()
    )


def can_reply_to_customer(user, issue: Issue, comment: IssueComment | None = None) -> bool:
    """Staff who may share a comment with a customer: active workspace members (not guests) who are project members
    or admins; and for someone else's comment, project admins only."""
    if not WorkspaceMember.objects.filter(
        workspace_id=issue.workspace_id, member=user, is_active=True, role__gte=ROLE.MEMBER.value
    ).exists():
        return False
    role = (
        ProjectMember.objects.filter(project_id=issue.project_id, member=user, is_active=True)
        .values_list("role", flat=True)
        .first()
    )
    if role is None or role < ROLE.MEMBER.value:
        return False
    if comment is not None and comment.actor_id != user.id and role < ROLE.ADMIN.value:
        return False
    return True


def reply_to_customer(user, comment: IssueComment, customer_request: CustomerRequest) -> PortalComment:
    already_shared = PortalError("This comment is already shared with a customer.", "ALREADY_SHARED", 409)
    if hasattr(comment, "portal_visibility"):
        raise already_shared
    if comment.actor is not None and comment.actor.is_bot:
        raise PortalError("Bot comments can't be shared with a customer.", "BOT_COMMENT")
    try:
        with transaction.atomic():
            visibility = PortalComment.objects.create(
                workspace_id=comment.workspace_id,
                customer_request=customer_request,
                comment=comment,
                source=PortalCommentSource.STAFF,
                marked_by=user,
            )
            notify_contacts(
                customer_request, PortalNoticeKind.REPLY, preview(comment.comment_html), portal_comment=visibility
            )
    except IntegrityError:
        # Two people shared it at once: one comment, one share.
        raise already_shared
    return visibility


# --------------------------------------------------------------------------- emails to contacts


def notify_contacts(customer_request: CustomerRequest, kind: str, detail: str = "", portal_comment=None) -> int:
    """Queue a notice for each active contact of the request's customer (when its portal is on). Sent in a digest
    by `plane.portal.tasks.send_portal_notices` once the transaction commits."""
    if not customer_portal_enabled(customer_request.customer_id):
        return 0
    if not PortalSettings.objects.filter(workspace_id=customer_request.workspace_id, enabled=True).exists():
        return 0
    contacts = PortalContact.objects.filter(customer_id=customer_request.customer_id, is_active=True)
    notices = PortalNotice.objects.bulk_create(
        [
            PortalNotice(
                contact=contact,
                customer_request=customer_request,
                kind=kind,
                detail=detail[:2000],
                portal_comment=portal_comment,
            )
            for contact in contacts
        ]
    )
    if notices:
        from plane.portal.tasks import send_portal_notices

        transaction.on_commit(lambda: send_portal_notices.apply_async(countdown=settings.PORTAL_NOTICE_DELAY_SECONDS))
    return len(notices)


def check_status_changes(request_ids) -> int:
    """Compare the requests' portal status with what their contacts were last told; queue a notice on a change."""
    requests = list(
        CustomerRequest.objects.filter(pk__in=request_ids, customer__portal_access__enabled=True).select_related(
            "customer"
        )
    )
    if not requests:
        return 0
    statuses = request_statuses(requests)
    known = dict(
        PortalRequestStatus.objects.filter(customer_request__in=requests).values_list("customer_request_id", "status")
    )
    changed = 0
    for customer_request in requests:
        status = statuses[customer_request.pk]
        # Turning a customer's portal on records every request's status (`record_statuses`); a request added since
        # started as Received.
        before = known.get(customer_request.pk, RECEIVED)
        if before == status:
            continue
        with transaction.atomic():
            PortalRequestStatus.objects.update_or_create(customer_request=customer_request, defaults={"status": status})
            notify_contacts(customer_request, PortalNoticeKind.STATUS, status)
        changed += 1
    return changed


def record_statuses(customer) -> None:
    """Note every request's current status without telling anyone: the baseline when a customer's portal is turned
    on, so what changed before isn't news."""
    requests = list(CustomerRequest.objects.filter(customer=customer))
    for request_id, status in request_statuses(requests).items():
        PortalRequestStatus.objects.update_or_create(customer_request_id=request_id, defaults={"status": status})
