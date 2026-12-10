# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Fixtures for the customer portal tests.

One workspace with the portal on and two customers, Acme and Globex, each with its portal on, a contact, a request
and a work item linked through that request. `portal_client(contact)` signs a contact in the way a browser does
(a real emailed token, traded for the session cookie) and sends the CSRF header on writes.
"""

from contextlib import contextmanager
from unittest import mock
from uuid import uuid4

import pytest
from django.core.cache import cache
from rest_framework.test import APIClient

from plane.db.models import Issue, IssueComment, Project, ProjectMember, State, User, Workspace, WorkspaceMember
from plane.db.models.api import APIToken
from plane.nexus.models import Customer, CustomerRequest, CustomerWorkItem
from plane.portal.auth import issue_login_token
from plane.portal.models import PortalContact, PortalCustomer, PortalSettings

ADMIN, MEMBER, GUEST = 20, 15, 5
SMTP = ("smtp.example.test", "user", "secret", "587", "1", "0", "Support <support@example.test>")
ORIGIN = "http://testserver"


@pytest.fixture(autouse=True)
def _clean_cache():
    for pattern in ("api_key:*", "portal:*", "throttle_portal*"):
        cache.delete_pattern(pattern)
    yield
    for pattern in ("api_key:*", "portal:*", "throttle_portal*"):
        cache.delete_pattern(pattern)


@pytest.fixture(autouse=True)
def _web_url(settings):
    settings.WEB_URL = "http://localhost"
    settings.SPACE_BASE_URL = None
    settings.SPACE_BASE_PATH = "/spaces/"


@pytest.fixture
def smtp():
    """Email is configured; messages land in Django's locmem outbox."""
    with (
        mock.patch("plane.portal.tasks.get_email_configuration", return_value=SMTP),
        mock.patch("plane.portal.views.admin.get_email_configuration", return_value=SMTP),
    ):
        yield


@pytest.fixture
def eager(settings):
    """Celery tasks run in-process (sending emails, issue activity)."""
    from plane.celery import app

    app.conf.task_always_eager = True
    app.conf.task_eager_propagates = True
    yield
    app.conf.task_always_eager = False
    app.conf.task_eager_propagates = False


def client_for(user) -> APIClient:
    token = APIToken.objects.create(user=user, label="test", token=f"tok-{uuid4().hex}")
    client = APIClient()
    client.credentials(HTTP_X_API_KEY=token.token)
    return client


def session_client_for(user) -> APIClient:
    """The web app's session cookie, as a browser on Plane's own origin sends it."""
    client = APIClient()
    client.force_login(user)
    client.defaults["HTTP_ORIGIN"] = ORIGIN
    return client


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
        return user

    return make


@pytest.fixture
def project(db, workspace, create_user):
    project = Project.objects.create(name="Support", identifier="SUP", workspace=workspace, created_by=create_user)
    ProjectMember.objects.create(project=project, member=create_user, role=ADMIN, is_active=True)
    State.objects.create(name="Todo", group="unstarted", project=project, workspace=workspace, default=True)
    State.objects.create(name="Doing", group="started", project=project, workspace=workspace)
    State.objects.create(name="Shipped", group="completed", project=project, workspace=workspace)
    State.objects.create(name="Won't do", group="cancelled", project=project, workspace=workspace)
    return project


def state(project, group):
    return State.objects.get(project=project, group=group)


@pytest.fixture
def admin(create_user):
    return create_user


@pytest.fixture
def admin_client(admin):
    return client_for(admin)


@pytest.fixture
def portal(workspace):
    return PortalSettings.objects.create(workspace=workspace, enabled=True, display_name="Acme Support")


def make_customer(workspace, name, enabled=True):
    customer = Customer.objects.create(workspace=workspace, name=name)
    PortalCustomer.objects.create(workspace=workspace, customer=customer, enabled=enabled)
    return customer


def make_contact(customer, email, name="Contact", **extra):
    return PortalContact.objects.create(
        workspace_id=customer.workspace_id, customer=customer, email=email, name=name, **extra
    )


def make_request(customer, name, issue=None):
    request = CustomerRequest.objects.create(workspace_id=customer.workspace_id, customer=customer, name=name)
    if issue is not None:
        CustomerWorkItem.objects.create(
            workspace_id=customer.workspace_id, customer=customer, customer_request=request, issue=issue
        )
    return request


def make_issue(project, name, **extra):
    return Issue.objects.create(name=name, project=project, workspace=project.workspace, **extra)


def make_comment(issue, actor, html="<p>Internal note</p>"):
    return IssueComment.objects.create(
        issue=issue, project=issue.project, workspace=issue.workspace, actor=actor, comment_html=html
    )


@pytest.fixture
def world(workspace, project, portal, admin):
    """Two customers of one workspace, each with a contact, a request and a linked work item."""
    acme = make_customer(workspace, "Acme")
    globex = make_customer(workspace, "Globex")
    acme_item = make_issue(project, "Acme export fails")
    globex_item = make_issue(project, "Globex invoice wrong")
    return {
        "acme": acme,
        "globex": globex,
        "ada": make_contact(acme, "ada@acme.test", "Ada"),
        "gus": make_contact(globex, "gus@globex.test", "Gus"),
        "acme_request": make_request(acme, "Export fails", acme_item),
        "globex_request": make_request(globex, "Invoice wrong", globex_item),
        "acme_item": acme_item,
        "globex_item": globex_item,
    }


class PortalClient:
    """A contact's browser: the portal cookie, the Plane origin and (after sign-in) the CSRF header."""

    def __init__(self, portal_key):
        self.key = portal_key
        self.client = APIClient()
        self.client.defaults["HTTP_ORIGIN"] = ORIGIN
        self.csrf = None

    def url(self, suffix=""):
        return f"/api/portal/{self.key}/{suffix}"

    def sign_in(self, contact):
        token = issue_login_token(contact)
        res = self.client.post(self.url("auth/verify/"), {"token": token}, format="json")
        assert res.status_code == 200, res.data
        self.csrf = res.data["csrf_token"]
        return res

    def get(self, suffix="", **kwargs):
        return self.client.get(self.url(suffix), **kwargs)

    def post(self, suffix, data=None, csrf=True, **kwargs):
        headers = {"HTTP_X_PORTAL_CSRF": self.csrf} if csrf and self.csrf else {}
        return self.client.post(self.url(suffix), data or {}, format="json", **headers, **kwargs)

    @property
    def cookie(self):
        return self.client.cookies.get("portal-session")


@pytest.fixture
def portal_client(portal):
    def make(contact=None, key=None):
        client = PortalClient(key or portal.key)
        if contact is not None:
            client.sign_in(contact)
        return client

    return make


@pytest.fixture
def other_workspace(db):
    owner = User.objects.create(email=f"{uuid4().hex[:8]}@x.test", username=uuid4().hex[:12])
    workspace = Workspace.objects.create(name="Other", slug=f"other-{uuid4().hex[:6]}", owner=owner)
    WorkspaceMember.objects.create(workspace=workspace, member=owner, role=ADMIN)
    return workspace, owner


@contextmanager
def no_tasks():
    """Swallow background tasks a view queues (issue activity) when a test doesn't look at them."""
    with mock.patch("plane.portal.services.issue_activity") as activity:
        yield activity
