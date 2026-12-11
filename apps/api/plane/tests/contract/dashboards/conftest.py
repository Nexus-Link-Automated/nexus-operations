# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Fixtures for the dashboard tests: two projects (A and B) and people with every role that matters.

| Who | Workspace | Project A | Project B |
|---|---|---|---|
| `owner` (create_user) | admin | admin | admin |
| `ws_admin_a` | admin | member | - |
| `member_a` | member | member | - |
| `member_b` | member | - | member |
| `guest_a` | member | guest (A does not let guests see all) | - |
| `ws_guest` | guest | guest | - |
"""

from datetime import datetime, timezone as dt_timezone
from uuid import uuid4

import pytest
from django.core.cache import cache
from rest_framework.test import APIClient

from plane.coding.models import CodingJob
from plane.dashboards.scope import viewer_scope
from plane.db.models import Issue, IssueActivity, Project, ProjectMember, State, User, Workspace, WorkspaceMember
from plane.db.models.api import APIToken
from plane.nexus.models import Customer, CustomerRequest, CustomerWorkItem, WorkItemWorkLog

ADMIN, MEMBER, GUEST = 20, 15, 5
UTC = dt_timezone.utc


def at(text: str) -> datetime:
    """An aware UTC datetime from "2026-12-31T23:00"."""
    return datetime.fromisoformat(text).replace(tzinfo=UTC)


@pytest.fixture(autouse=True)
def _no_cache(settings):
    """Every test computes afresh unless it turns the cache on itself."""
    settings.DASHBOARD_CACHE_SECONDS = 0
    cache.delete_pattern("dashboards:*")
    cache.delete_pattern("api_key:*")
    yield
    cache.delete_pattern("dashboards:*")
    cache.delete_pattern("api_key:*")


def token_client(user) -> APIClient:
    token = APIToken.objects.create(user=user, label="test", token=f"tok-{uuid4().hex}")
    client = APIClient()
    client.credentials(HTTP_X_API_KEY=token.token)
    return client


def session(user, origin="http://testserver") -> APIClient:
    """A real session, as the web app has: the login cookie, and the app's own origin on writes."""
    client = APIClient(HTTP_ORIGIN=origin)
    client.force_login(user)
    return client


def make_states(project):
    states = {}
    for name, group in (
        ("Backlog", "backlog"),
        ("Todo", "unstarted"),
        ("Doing", "started"),
        ("Review", "started"),
        ("Done", "completed"),
        ("Dropped", "cancelled"),
    ):
        states[name.lower()] = State.objects.create(
            name=name, group=group, project=project, workspace=project.workspace, default=name == "Todo"
        )
    return states


class World:
    """Builds rows with exact timestamps (auto_now_add fields are set afterwards with update())."""

    def __init__(self, workspace, owner):
        self.workspace = workspace
        self.owner = owner
        self.a = Project.objects.create(name="Alpha", identifier="ALP", workspace=workspace, created_by=owner)
        self.b = Project.objects.create(name="Beta", identifier="BET", workspace=workspace, created_by=owner)
        self.states = {self.a.id: make_states(self.a), self.b.id: make_states(self.b)}
        ProjectMember.objects.create(project=self.a, member=owner, role=ADMIN, is_active=True)
        ProjectMember.objects.create(project=self.b, member=owner, role=ADMIN, is_active=True)
        self.ws_admin_a = self.user("Wanda", ADMIN, {self.a: MEMBER})
        self.member_a = self.user("Mia", MEMBER, {self.a: MEMBER})
        self.member_b = self.user("Ben", MEMBER, {self.b: MEMBER})
        self.guest_a = self.user("Gus", MEMBER, {self.a: GUEST})
        self.ws_guest = self.user("Wes", GUEST, {self.a: GUEST})

    def user(self, name, role, projects=None, workspace=None):
        user = User.objects.create(
            email=f"{name.lower()}-{uuid4().hex[:6]}@example.com", username=uuid4().hex[:12], display_name=name
        )
        WorkspaceMember.objects.create(workspace=workspace or self.workspace, member=user, role=role)
        for project, project_role in (projects or {}).items():
            ProjectMember.objects.create(project=project, member=user, role=project_role, is_active=True)
        return user

    def state(self, project, name):
        return self.states[project.id][name]

    def item(self, project, state="todo", *, created=None, completed=None, creator=None, priority="none", **extra):
        issue = Issue.objects.create(
            name=f"Item {uuid4().hex[:6]}",
            project=project,
            workspace=project.workspace,
            state=self.state(project, state),
            priority=priority,
            **extra,
        )
        updates = {"created_by_id": (creator or self.owner).id}
        if created is not None:
            updates["created_at"] = created
        if completed is not None:
            updates["completed_at"] = completed
        Issue.all_objects.filter(pk=issue.pk).update(**updates)
        issue.refresh_from_db()
        return issue

    def soft_delete(self, issue):
        Issue.all_objects.filter(pk=issue.pk).update(deleted_at=at("2027-01-01T00:00"))

    def started(self, issue, when, state="doing"):
        activity = IssueActivity.objects.create(
            issue=issue,
            project=issue.project,
            workspace=issue.workspace,
            verb="updated",
            field="state",
            new_identifier=self.state(issue.project, state).id,
        )
        IssueActivity.objects.filter(pk=activity.pk).update(created_at=when)

    def log(self, issue, minutes, who, when, day=None):
        """A work log written at `when` for the work of `day` (`logged_on`; by default the UTC date of `when`)."""
        log = WorkItemWorkLog.objects.create(
            issue=issue,
            project=issue.project,
            workspace=issue.workspace,
            duration=minutes,
            logged_by=who,
            logged_on=day or when.date(),
        )
        WorkItemWorkLog.objects.filter(pk=log.pk).update(created_at=when)
        return log

    def customer(self, name, **extra):
        return Customer.objects.create(workspace=self.workspace, name=name, **extra)

    def request(self, customer, name, when, **extra):
        request = CustomerRequest.objects.create(workspace=self.workspace, customer=customer, name=name, **extra)
        CustomerRequest.objects.filter(pk=request.pk).update(created_at=when)
        return request

    def link(self, customer, issue, request=None):
        return CustomerWorkItem.objects.create(
            workspace=self.workspace, customer=customer, issue=issue, customer_request=request
        )

    def job(self, issue, *, created, agent="codex", action="fix_bug", status="finished", outcome=None, run=None):
        job = CodingJob.objects.create(
            issue=issue, action=action, agent=agent, requested_by=self.owner, status=status, outcome=outcome
        )
        updates = {"created_at": created}
        if run is not None:
            updates.update(started_at=created, finished_at=created + run)
        CodingJob.objects.filter(pk=job.pk).update(**updates)
        return job

    def scope(self, user):
        self.workspace.refresh_from_db()
        return viewer_scope(user, self.workspace)


@pytest.fixture
def world(db, workspace, create_user):
    create_user.display_name = "Olive"
    create_user.save()
    return World(workspace, create_user)


@pytest.fixture
def other_workspace(db):
    owner = User.objects.create(email=f"{uuid4().hex[:8]}@x.com", username=uuid4().hex[:12])
    workspace = Workspace.objects.create(name="Other", slug=f"other-{uuid4().hex[:6]}", owner=owner)
    WorkspaceMember.objects.create(workspace=workspace, member=owner, role=ADMIN)
    return {"workspace": workspace, "owner": owner}


@pytest.fixture
def url(workspace):
    def build(suffix="", base="/api/v1"):
        return f"{base}/workspaces/{workspace.slug}/dashboard/{suffix}"

    return build
