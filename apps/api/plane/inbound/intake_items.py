# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Creating intake items, comments and attachments the way Plane's own endpoints do.

- An intake item goes through the web app's intake create path: `IssueCreateSerializer` in the project's triage
  state (the default assignee applies), an `IntakeIssue`, then `issue_activity` (`issue.activity.created` with the
  intake id, so the activity feed, notifications and the chat feed see it) and the description version task.
- A comment goes through the public API's comment serializer and the same activity and webhook tasks a comment
  POST queues.
- An attachment is a `FileAsset` uploaded to storage by the server, then announced with the activity an upload
  confirmation sends.

Every task is queued on commit: nothing is announced for a message whose transaction rolls back.
Callers impersonate the actor (`crum.impersonate`) so `created_by` is set as it is in a request.
"""

import io
import json
import uuid
from dataclasses import dataclass

from django.conf import settings
from django.core.serializers.json import DjangoJSONEncoder
from django.db import IntegrityError, transaction
from django.utils import timezone

from plane.api.serializers import (
    IssueAttachmentSerializer,
    IssueCommentCreateSerializer,
    IssueCommentSerializer,
)
from plane.app.serializers import IssueCreateSerializer
from plane.bgtasks.issue_activities_task import issue_activity
from plane.bgtasks.issue_description_version_task import issue_description_version_task
from plane.bgtasks.webhook_task import model_activity
from plane.db.models import FileAsset, Intake, IntakeIssue, Issue, IssueComment, State, StateGroup
from plane.settings.storage import S3Storage
from plane.utils.content_validator import validate_html_content
from plane.utils.host import base_host
from plane.utils.path_validator import sanitize_filename

PRIORITIES = ("urgent", "high", "medium", "low", "none")
MAX_ATTACHMENTS = 10


def _origin() -> str:
    # Inbound mail arrives with no request of the web app; links in notifications use its configured address.
    return base_host(request=None, is_app=True)


def default_intake(project) -> Intake:
    """The project's intake, created as the web app does when intake is turned on without one."""
    intake = Intake.objects.filter(project=project).first()
    if intake is not None:
        return intake
    try:
        with transaction.atomic():
            return Intake.objects.create(name=f"{project.name} Intake", project=project, is_default=True)
    except IntegrityError:
        return Intake.objects.filter(project=project).first()


def triage_state(project) -> State:
    state = State.triage_objects.filter(project=project).first()
    if state is not None:
        return state
    return State.objects.create(
        name="Triage",
        group=StateGroup.TRIAGE.value,
        project=project,
        workspace_id=project.workspace_id,
        color="#4E5355",
        sequence=65000,
        default=False,
    )


def sanitize_html(html: str) -> str:
    _, _, clean = validate_html_content(html or "")
    return clean if clean else "<p></p>"


def create_intake_item(
    *,
    project,
    actor,
    name: str,
    description_html: str,
    source: str,
    source_email: str = "",
    priority: str = "none",
    extra: dict | None = None,
) -> IntakeIssue:
    """Create the work item and its intake record; queue the tasks the web app's intake create queues."""
    intake = default_intake(project)
    issue_data = {
        "name": (name or "").strip()[:255] or "(no subject)",
        "description_html": sanitize_html(description_html),
        "priority": priority if priority in PRIORITIES else "none",
        "state_id": triage_state(project).id,
    }
    serializer = IssueCreateSerializer(
        data=issue_data,
        context={
            "project_id": project.id,
            "workspace_id": project.workspace_id,
            "default_assignee_id": project.default_assignee_id,
            "allow_triage_state": True,
        },
    )
    serializer.is_valid(raise_exception=True)
    issue = serializer.save()
    intake_issue = IntakeIssue.objects.create(
        intake=intake,
        project=project,
        issue=issue,
        source=source,
        source_email=source_email or None,
        external_source="inbound",
        extra=extra or {},
    )
    requested = json.dumps({"issue": issue_data}, cls=DjangoJSONEncoder)

    def queue():
        issue_activity.delay(
            type="issue.activity.created",
            requested_data=requested,
            actor_id=str(actor.id),
            issue_id=str(issue.id),
            project_id=str(project.id),
            current_instance=None,
            epoch=int(timezone.now().timestamp()),
            notification=True,
            origin=_origin(),
            intake=str(intake_issue.id),
        )
        issue_description_version_task.delay(
            updated_issue=json.dumps(issue_data, cls=DjangoJSONEncoder),
            issue_id=str(issue.id),
            user_id=str(actor.id),
            is_creating=True,
        )

    transaction.on_commit(queue)
    return intake_issue


def add_comment(issue: Issue, comment_html: str, actor) -> IssueComment:
    """Post a comment the way the public API's comment POST does, telling the work item's subscribers."""
    data = {"comment_html": sanitize_html(comment_html), "access": "INTERNAL"}
    serializer = IssueCommentCreateSerializer(data=data)
    serializer.is_valid(raise_exception=True)
    serializer.save(project_id=issue.project_id, issue_id=issue.id, actor=actor)
    comment = IssueComment.objects.get(pk=serializer.instance.id)
    created = IssueCommentSerializer(comment).data
    slug = issue.workspace.slug

    def queue():
        issue_activity.delay(
            type="comment.activity.created",
            requested_data=json.dumps(created, cls=DjangoJSONEncoder),
            actor_id=str(actor.id),
            issue_id=str(issue.id),
            project_id=str(issue.project_id),
            current_instance=None,
            epoch=int(timezone.now().timestamp()),
            notification=True,
            subscriber=False,
            origin=_origin(),
        )
        model_activity.delay(
            model_name="issue_comment",
            model_id=str(comment.id),
            requested_data=data,
            current_instance=None,
            actor_id=actor.id,
            slug=slug,
            origin=_origin(),
        )

    transaction.on_commit(queue)
    return comment


@dataclass
class Attachment:
    filename: str
    content_type: str
    content: bytes


@dataclass
class StoredFile:
    name: str
    content_type: str
    size: int
    key: str


def attachment_limits() -> tuple[int, list[str]]:
    return settings.FILE_SIZE_LIMIT, settings.ATTACHMENT_MIME_TYPES


def upload_attachments(workspace, attachments: list[Attachment]) -> tuple[list[StoredFile], list[str]]:
    """Upload the attachments the work item may hold; return them and a note for each one left out.

    The same limits as an upload through the API: the instance's file size limit and its attachment types.
    Uploading happens before the database transaction, so a failed upload never leaves a row behind; a stored file
    whose transaction then fails is removed again (`discard_uploads`).
    """
    size_limit, allowed_types = attachment_limits()
    stored: list[StoredFile] = []
    skipped: list[str] = []
    storage = None
    for index, attachment in enumerate(attachments):
        name = sanitize_filename(attachment.filename) or f"attachment-{index + 1}"
        content_type = (attachment.content_type or "").split(";")[0].strip().lower()
        size = len(attachment.content or b"")
        if len(stored) >= MAX_ATTACHMENTS:
            skipped.append(f"{name}: more than {MAX_ATTACHMENTS} attachments")
            continue
        if size <= 0:
            skipped.append(f"{name}: empty")
            continue
        if size > size_limit:
            skipped.append(f"{name}: larger than {size_limit // (1024 * 1024) or 1} MB")
            continue
        if content_type not in allowed_types:
            skipped.append(f"{name}: file type {content_type or 'unknown'} is not allowed")
            continue
        key = f"{workspace.id}/{uuid.uuid4().hex}-{name}"
        storage = storage or S3Storage()
        if not storage.upload_file(io.BytesIO(attachment.content), key, content_type=content_type):
            skipped.append(f"{name}: could not be stored")
            continue
        stored.append(StoredFile(name=name, content_type=content_type, size=size, key=key))
    return stored, skipped


def discard_uploads(stored: list[StoredFile]) -> None:
    if stored:
        S3Storage().delete_files([item.key for item in stored])


def attach_files(issue: Issue, stored: list[StoredFile], actor) -> list[FileAsset]:
    """The work item's attachment rows for files already in storage, and their activity on commit."""
    assets = []
    for item in stored:
        asset = FileAsset.objects.create(
            attributes={"name": item.name, "type": item.content_type, "size": item.size},
            asset=item.key,
            size=item.size,
            workspace_id=issue.workspace_id,
            project_id=issue.project_id,
            issue_id=issue.id,
            entity_type=FileAsset.EntityTypeContext.ISSUE_ATTACHMENT,
            is_uploaded=True,
            created_by=actor,
            external_source="inbound",
        )
        assets.append(asset)
        current = json.dumps(IssueAttachmentSerializer(asset).data, cls=DjangoJSONEncoder)

        def queue(current=current):
            issue_activity.delay(
                type="attachment.activity.created",
                requested_data=None,
                actor_id=str(actor.id),
                issue_id=str(issue.id),
                project_id=str(issue.project_id),
                current_instance=current,
                epoch=int(timezone.now().timestamp()),
                notification=True,
                origin=_origin(),
            )

        transaction.on_commit(queue)
    return assets
