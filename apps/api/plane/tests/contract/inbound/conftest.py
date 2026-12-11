# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Fixtures for the inbound intake tests.

The default `create_user` is a workspace admin and the project's admin. The project has Intake on. Tasks queued on
commit (activity, notifications, triage) are recorded instead of sent; storage is an in-memory fake.
"""

from email.message import EmailMessage
from unittest import mock
from uuid import uuid4

import pytest
from django.core.cache import cache
from rest_framework.test import APIClient

from plane.db.models import Project, ProjectMember, State, User, Workspace, WorkspaceMember
from plane.db.models.api import APIToken
from plane.inbound import channels
from plane.inbound.models import ChannelKind

ADMIN, MEMBER, GUEST = 20, 15, 5


@pytest.fixture(autouse=True)
def _clean_cache():
    cache.clear()
    yield
    cache.clear()


def client_for(user) -> APIClient:
    token = APIToken.objects.create(user=user, label="test", token=f"tok-{uuid4().hex}")
    client = APIClient()
    client.credentials(HTTP_X_API_KEY=token.token)
    return client


def session_for(user) -> APIClient:
    client = APIClient()
    client.force_authenticate(user=user)
    return client


@pytest.fixture
def make_user(db):
    def make(role=MEMBER, workspace=None, project=None, project_role=None, email=None, is_bot=False):
        user = User.objects.create(
            email=email or f"{uuid4().hex[:10]}@example.com",
            username=uuid4().hex[:12],
            display_name=uuid4().hex[:6],
            is_bot=is_bot,
        )
        if workspace is not None:
            WorkspaceMember.objects.create(workspace=workspace, member=user, role=role)
        if project is not None:
            ProjectMember.objects.create(project=project, member=user, role=project_role or role, is_active=True)
        return user, client_for(user)

    return make


@pytest.fixture
def project(db, workspace, create_user):
    project = Project.objects.create(
        name="Support", identifier="SUP", workspace=workspace, created_by=create_user, intake_view=True
    )
    ProjectMember.objects.create(project=project, member=create_user, role=ADMIN, is_active=True)
    State.objects.create(name="Todo", group="unstarted", project=project, workspace=workspace, default=True)
    State.objects.create(name="Done", group="completed", project=project, workspace=workspace)
    return project


@pytest.fixture
def admin(create_user, api_key_client):
    return create_user, api_key_client


@pytest.fixture
def member(make_user, workspace, project):
    return make_user(MEMBER, workspace=workspace, project=project)


@pytest.fixture
def guest(make_user, workspace, project):
    return make_user(GUEST, workspace=workspace, project=project)


@pytest.fixture
def outsider(make_user, workspace):
    """A workspace member who is not in the project."""
    return make_user(MEMBER, workspace=workspace)


@pytest.fixture
def other_workspace(db):
    owner = User.objects.create(email=f"{uuid4().hex[:8]}@x.com", username=uuid4().hex[:12])
    workspace = Workspace.objects.create(name="Other", slug=f"other-{uuid4().hex[:6]}", owner=owner)
    WorkspaceMember.objects.create(workspace=workspace, member=owner, role=ADMIN)
    project = Project.objects.create(
        name="Other", identifier="OTH", workspace=workspace, created_by=owner, intake_view=True
    )
    ProjectMember.objects.create(project=project, member=owner, role=ADMIN, is_active=True)
    return {"workspace": workspace, "project": project, "owner": owner, "client": client_for(owner)}


@pytest.fixture
def channels_url(workspace):
    def url(project_id, suffix="", base="/api/v1", slug=None):
        return f"{base}/workspaces/{slug or workspace.slug}/projects/{project_id}/inbound-channels/{suffix}"

    return url


class Recorder:
    def __init__(self):
        self.issue_activity = mock.MagicMock()
        self.description_version = mock.MagicMock()
        self.model_activity = mock.MagicMock()
        self.triage = mock.MagicMock()
        self.poll = mock.MagicMock()

    def activity_types(self):
        return [call.kwargs["type"] for call in self.issue_activity.delay.call_args_list]


@pytest.fixture
def tasks():
    """Every task the app queues, recorded. Tests run in a transaction, so on-commit callbacks need
    `django_capture_on_commit_callbacks(execute=True)` (`commit` below) to run."""
    recorded = Recorder()
    with (
        mock.patch("plane.inbound.intake_items.issue_activity", recorded.issue_activity),
        mock.patch("plane.inbound.intake_items.issue_description_version_task", recorded.description_version),
        mock.patch("plane.inbound.intake_items.model_activity", recorded.model_activity),
        mock.patch("plane.inbound.triage.issue_activity", recorded.issue_activity),
        mock.patch("plane.inbound.tasks.triage_intake_item", recorded.triage),
        mock.patch("plane.inbound.tasks.poll_inbound_channel", recorded.poll),
    ):
        yield recorded


@pytest.fixture
def commit(django_capture_on_commit_callbacks):
    return lambda: django_capture_on_commit_callbacks(execute=True)


class FakeStorage:
    """In place of S3Storage: keeps what was uploaded."""

    objects: dict = {}
    fail = False

    def __init__(self, *args, **kwargs):
        pass

    def upload_file(self, file_obj, object_name, content_type=None, extra_args=None):
        if FakeStorage.fail:
            return False
        FakeStorage.objects[object_name] = (file_obj.read(), content_type)
        return True

    def delete_files(self, object_names):
        for name in object_names:
            FakeStorage.objects.pop(name, None)
        return True


@pytest.fixture(autouse=True)
def storage():
    FakeStorage.objects = {}
    FakeStorage.fail = False
    with mock.patch("plane.inbound.intake_items.S3Storage", FakeStorage):
        yield FakeStorage


@pytest.fixture
def make_channel(project):
    def make(kind=ChannelKind.WEBHOOK, target=None, **fields):
        data = {"kind": kind, "name": f"{kind} channel"}
        if kind == ChannelKind.IMAP:
            data.update(imap_host="imap.example.com", imap_username="support@example.com", imap_password="s3cret")
        if kind == ChannelKind.FORM:
            data.update(
                form_fields=[
                    {"id": "subject", "label": "Subject", "type": "text", "required": True, "maps_to": "title"},
                    {"id": "email", "label": "Your email", "type": "email", "required": True, "maps_to": "email"},
                    {"id": "details", "label": "Details", "type": "textarea", "maps_to": "description"},
                ]
            )
        data.update(fields)
        channel, token = channels.create(target or project, data)
        channel.token = token
        return channel

    return make


def email_bytes(
    *,
    subject="Printer is on fire",
    sender="Ann Customer <ann@acme.test>",
    text="It started smoking this morning.",
    html=None,
    message_id=None,
    in_reply_to=None,
    references=None,
    headers=None,
    attachments=(),
) -> bytes:
    msg = EmailMessage()
    msg["From"] = sender
    msg["To"] = "support@example.com"
    msg["Subject"] = subject
    msg["Message-ID"] = message_id or f"<{uuid4().hex}@mail.acme.test>"
    if in_reply_to:
        msg["In-Reply-To"] = in_reply_to
    if references:
        msg["References"] = references
    for name, value in (headers or {}).items():
        msg[name] = value
    msg.set_content(text)
    if html:
        msg.add_alternative(html, subtype="html")
    for filename, content_type, content in attachments:
        maintype, subtype = content_type.split("/")
        msg.add_attachment(content, maintype=maintype, subtype=subtype, filename=filename)
    return msg.as_bytes()
