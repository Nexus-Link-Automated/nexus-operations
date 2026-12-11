# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Fixtures for the automation tests.

The default `create_user` is a workspace admin and project admin. The project has Todo (default), In Progress, Done
and two labels. `eager` runs the whole flow in the test: `issue_activity` queued by any change runs at once, the
event it queues is dispatched, and each queued run is executed, all through the real code paths (only the
notification and webhook-model tasks are replaced).
"""

from contextlib import contextmanager
from unittest import mock
from uuid import uuid4

import pytest
from django.core.cache import cache
from rest_framework.test import APIClient

from plane.automation import engine
from plane.automation.models import AutomationRule
from plane.bgtasks.issue_activities_task import issue_activity
from plane.db.models import Issue, Label, Project, ProjectMember, State, User, Workspace, WorkspaceMember
from plane.db.models.api import APIToken

ADMIN, MEMBER, GUEST = 20, 15, 5


@pytest.fixture(autouse=True)
def _reset_throttles():
    cache.delete_pattern("api_key:*")
    cache.delete_pattern("automation_manual:*")
    yield
    cache.delete_pattern("api_key:*")


def client_for(user, label="test") -> APIClient:
    token = APIToken.objects.create(user=user, label=label, token=f"tok-{uuid4().hex}")
    client = APIClient()
    client.credentials(HTTP_X_API_KEY=token.token)
    return client


def session_for(user) -> APIClient:
    client = APIClient()
    client.force_authenticate(user=user)
    return client


def make_state(project, name, group="started", **extra):
    return State.objects.create(name=name, group=group, project=project, workspace=project.workspace, **extra)


def make_issue(project, name="Login breaks", **extra):
    return Issue.objects.create(name=name, project=project, workspace=project.workspace, **extra)


@pytest.fixture
def make_user(db):
    def make(role=MEMBER, workspace=None, project=None, project_role=None, name=""):
        user = User.objects.create(
            email=f"{uuid4().hex[:10]}@example.com", username=uuid4().hex[:12], display_name=name or uuid4().hex[:6]
        )
        if workspace is not None:
            WorkspaceMember.objects.create(workspace=workspace, member=user, role=role)
        if project is not None:
            ProjectMember.objects.create(project=project, member=user, role=project_role or role, is_active=True)
        return user, client_for(user)

    return make


@pytest.fixture
def project(db, workspace, create_user):
    project = Project.objects.create(name="App", identifier="APP", workspace=workspace, created_by=create_user)
    ProjectMember.objects.create(project=project, member=create_user, role=ADMIN, is_active=True)
    make_state(project, "Todo", group="unstarted", default=True)
    make_state(project, "In Progress")
    make_state(project, "Done", group="completed")
    Label.objects.create(name="bug", project=project, workspace=workspace)
    Label.objects.create(name="urgent", project=project, workspace=workspace)
    return project


@pytest.fixture
def states(project):
    return {state.name.lower(): state for state in State.objects.filter(project=project)}


@pytest.fixture
def labels(project):
    return {label.name: label for label in Label.objects.filter(project=project)}


@pytest.fixture
def issue(project, states):
    return make_issue(project, state=states["todo"])


@pytest.fixture
def admin(create_user, api_key_client):
    return create_user, api_key_client


@pytest.fixture
def member(make_user, workspace, project):
    return make_user(MEMBER, workspace=workspace, project=project, name="Mia Member")


@pytest.fixture
def guest(make_user, workspace, project):
    return make_user(GUEST, workspace=workspace, project=project)


@pytest.fixture
def other_workspace(db):
    owner = User.objects.create(email=f"{uuid4().hex[:8]}@x.com", username=uuid4().hex[:12])
    workspace = Workspace.objects.create(name="Other", slug=f"other-{uuid4().hex[:6]}", owner=owner)
    WorkspaceMember.objects.create(workspace=workspace, member=owner, role=ADMIN)
    project = Project.objects.create(name="Other", identifier="OTH", workspace=workspace, created_by=owner)
    ProjectMember.objects.create(project=project, member=owner, role=ADMIN, is_active=True)
    state = make_state(project, "Todo", group="unstarted", default=True)
    label = Label.objects.create(name="theirs", project=project, workspace=workspace)
    issue = make_issue(project, "Other item", state=state)
    rule = AutomationRule.objects.create(
        workspace=workspace,
        project=project,
        name="Theirs",
        trigger_type="manual",
        actions=[{"type": "set_priority", "config": {"priority": "high"}}],
        owner=owner,
    )
    return {
        "workspace": workspace,
        "project": project,
        "state": state,
        "label": label,
        "issue": issue,
        "owner": owner,
        "rule": rule,
    }


@pytest.fixture
def rules_url(workspace):
    def url(project_id=None, suffix="", base="/api/v1"):
        scope = f"projects/{project_id}/" if project_id else ""
        return f"{base}/workspaces/{workspace.slug}/{scope}automations/{suffix}"

    return url


def make_rule(project=None, workspace=None, owner=None, **fields):
    workspace = workspace or project.workspace
    defaults = {
        "name": "Rule",
        "trigger_type": "work_item_created",
        "trigger_config": {},
        "conditions": {},
        "actions": [{"type": "set_priority", "config": {"priority": "high"}}],
    }
    defaults.update(fields)
    rule = AutomationRule(workspace=workspace, project=project, owner=owner, **defaults)
    rule.next_run_at = engine.schedule_next(rule)
    rule.save()
    return rule


class Eager:
    """Records what the engine queued and runs it."""

    def __init__(self):
        self.notifications = mock.MagicMock()
        self.model_activity = mock.MagicMock()
        self.dispatched = []
        self.executed = []

    def dispatch(self, event):
        self.dispatched.append(event)
        return engine.dispatch_and_queue(event)

    def execute(self, run_id):
        self.executed.append(str(run_id))
        try:
            return engine.execute(run_id)
        except engine.RetryLater:
            return None


@pytest.fixture
def eager(django_capture_on_commit_callbacks):
    """Run everything queued on commit inside `with eager.flow():`."""
    from plane.automation import tasks

    recorder = Eager()

    @contextmanager
    def flow():
        with django_capture_on_commit_callbacks(execute=True):
            yield

    recorder.flow = flow
    with (
        mock.patch("plane.bgtasks.issue_activities_task.notifications", recorder.notifications),
        mock.patch("plane.bgtasks.webhook_task.model_activity.delay", recorder.model_activity),
        mock.patch.object(issue_activity, "delay", side_effect=lambda **kwargs: issue_activity(**kwargs)),
        mock.patch.object(tasks.dispatch_automation_event, "delay", side_effect=recorder.dispatch),
        mock.patch.object(tasks.execute_automation_run, "delay", side_effect=recorder.execute),
    ):
        yield recorder


class FakeResponse:
    """What `pinned_fetch(..., stream=True)` returns to a webhook action: a status and a body read in chunks. Reading
    the whole body at once (`.text`) fails the test."""

    def __init__(self, status_code, body=b"", chunks=None):
        self.status_code = status_code
        self.body = body
        self.chunks = chunks
        self.closed = False

    def iter_content(self, chunk_size=1):
        if self.chunks is not None:
            yield from self.chunks
            return
        for start in range(0, len(self.body), chunk_size):
            yield self.body[start : start + chunk_size]

    @property
    def text(self):
        raise AssertionError("The webhook action read the whole answer.")

    def close(self):
        self.closed = True


def update_issue(client, issue, data, base="/api/v1"):
    """PATCH a work item through the public API, as a person would."""
    return client.patch(
        f"{base}/workspaces/{issue.workspace.slug}/projects/{issue.project_id}/work-items/{issue.id}/",
        data,
        format="json",
    )
