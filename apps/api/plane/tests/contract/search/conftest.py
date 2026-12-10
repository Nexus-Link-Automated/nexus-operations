# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Fixtures for the search contract tests.

`world` is one workspace with people in every role and content of every kind, indexed:
- project App (`APP`): admin (project admin), member, guest (guests see only their own), bot (member);
- project Open (`OPN`): admin, guest; `guest_view_all_features` on, so the guest sees everything there;
- project Secret (`SEC`): admin only;
- channels: a public one with admin and member, a private one with admin only, a DM between admin and member;
- an outsider in another workspace.
Every searchable text holds the word `zebra`, plus a word naming where it is, so a test can ask "which of these
can this person find".
"""

from dataclasses import dataclass, field
from unittest import mock
from uuid import uuid4

import pytest
from django.core.cache import cache
from django.db import connection
from django.utils import timezone
from rest_framework.test import APIClient

from plane.chat.models import Channel, ChannelKind, ChannelMember, ChannelMemberRole, Message
from plane.db.models import (
    Issue,
    IssueComment,
    Page,
    Project,
    ProjectMember,
    ProjectPage,
    State,
    User,
    Workspace,
    WorkspaceMember,
)
from plane.db.models.api import APIToken
from plane.search import config as search_config
from plane.search.indexing import index_entity
from plane.search.models import DocumentKind

ADMIN, MEMBER, GUEST = 20, 15, 5


@dataclass
class Actor:
    user: User
    session: APIClient
    token: APIClient


@dataclass
class World:
    workspace: Workspace
    people: dict = field(default_factory=dict)
    projects: dict = field(default_factory=dict)
    states: dict = field(default_factory=dict)
    items: dict = field(default_factory=dict)
    comments: dict = field(default_factory=dict)
    pages: dict = field(default_factory=dict)
    channels: dict = field(default_factory=dict)
    messages: dict = field(default_factory=dict)

    def __getattr__(self, name):
        people = self.__dict__.get("people", {})
        if name in people:
            return people[name]
        raise AttributeError(name)


@pytest.fixture(autouse=True)
def _isolated(db):
    """No broker, fresh rate limits and probes, and pg_trgm installed (migration 0002 does it in real databases)."""
    cache.delete_pattern("search_throttle:*")
    cache.delete_pattern("search:*")
    cache.delete_pattern("api_key:*")
    with connection.cursor() as cursor:
        cursor.execute("CREATE EXTENSION IF NOT EXISTS pg_trgm")
    search_config.forget_probes()
    with (
        mock.patch("plane.db.mixins.soft_delete_related_objects"),
        mock.patch("plane.search.tasks.index_search_entity.apply_async") as queued,
    ):
        yield queued
    search_config.forget_probes()
    cache.delete_pattern("search_throttle:*")


def actor(user) -> Actor:
    session = APIClient()
    session.force_authenticate(user=user)
    token = APIToken.objects.create(user=user, label="test", token=f"tok-{uuid4().hex}")
    pat = APIClient()
    pat.credentials(HTTP_X_API_KEY=token.token)
    return Actor(user, session, pat)


def make_user(name, **extra):
    return User.objects.create(
        email=f"{name}-{uuid4().hex[:6]}@example.com", username=f"{name}{uuid4().hex[:8]}", display_name=name, **extra
    )


def reindex():
    """Index everything there is, as the backfill would."""
    for kind, model in (
        (DocumentKind.WORK_ITEM, Issue),
        (DocumentKind.COMMENT, IssueComment),
        (DocumentKind.PAGE, Page),
    ):
        for pk in model.all_objects.values_list("pk", flat=True):
            index_entity(kind, pk)


def search(client, slug, q, api="app", **params):
    prefix = "/api/v1" if api == "pat" else "/api"
    return client.get(f"{prefix}/workspaces/{slug}/workspace-search/", {"q": q, **params})


def found(response):
    assert response.status_code == 200, response.content
    return {(result["type"], result["id"]) for result in response.json()["results"]}


@pytest.fixture
def world(db, create_user):
    workspace = Workspace.objects.create(name="Acme", slug=f"acme-{uuid4().hex[:6]}", owner=create_user)
    w = World(workspace=workspace)
    admin = create_user
    member, guest, bot, outsider = (
        make_user("member"),
        make_user("guest"),
        make_user("bot", is_bot=True),
        make_user("out"),
    )
    for user, role in ((admin, ADMIN), (member, MEMBER), (guest, GUEST), (bot, MEMBER)):
        WorkspaceMember.objects.create(workspace=workspace, member=user, role=role)
    other = Workspace.objects.create(name="Other", slug=f"other-{uuid4().hex[:6]}", owner=outsider)
    WorkspaceMember.objects.create(workspace=other, member=outsider, role=ADMIN)
    w.people = {
        name: actor(user)
        for name, user in (("admin", admin), ("member", member), ("guest", guest), ("bot", bot), ("outsider", outsider))
    }
    w.other_workspace = other

    def project(key, name, identifier, members, **extra):
        p = Project.objects.create(name=name, identifier=identifier, workspace=workspace, created_by=admin, **extra)
        for user, role in members:
            ProjectMember.objects.create(project=p, member=user, role=role, is_active=True)
        w.projects[key] = p
        w.states[key] = {
            "todo": State.objects.create(name="Todo", group="unstarted", project=p, workspace=workspace, default=True),
            "doing": State.objects.create(name="Doing", group="started", project=p, workspace=workspace),
            "done": State.objects.create(name="Done", group="completed", project=p, workspace=workspace),
            "triage": State.objects.create(name="Triage", group="triage", project=p, workspace=workspace),
        }
        return p

    app = project("app", "App", "APP", [(admin, ADMIN), (member, MEMBER), (guest, GUEST), (bot, MEMBER)])
    opn = project("open", "Open", "OPN", [(admin, ADMIN), (guest, GUEST)], guest_view_all_features=True)
    sec = project("secret", "Secret", "SEC", [(admin, ADMIN)])

    def item(key, p, name, description, created_by=admin, state="todo", **extra):
        issue = Issue(
            name=name,
            description_html=f"<p>{description}</p>",
            project=p,
            workspace=workspace,
            state=w.states[[k for k, v in w.projects.items() if v == p][0]][state],
            **extra,
        )
        # Without a request there is no current user: say who created it, or it is nobody's.
        issue.save(created_by_id=created_by.id)
        w.items[key] = issue
        return issue

    item("app_admin", app, "Zebra crossing login", "admins item about zebra appadmin")
    item("app_guest", app, "Guest zebra report", "the guest wrote this zebra appguest", created_by=guest)
    item("open_admin", opn, "Open zebra item", "zebra openadmin")
    item("secret", sec, "Secret zebra plan", "zebra secretplan")
    item("archived", app, "Archived zebra", "zebra archiveditem", archived_at=timezone.now().date())
    item("triage", app, "Intake zebra email", "zebra triageitem", state="triage")
    deleted = item("deleted", app, "Deleted zebra", "zebra deleteditem")
    deleted.deleted_at = timezone.now()
    deleted.save()

    def comment(key, issue, text, actor_user=admin):
        c = IssueComment.objects.create(
            issue=issue, project=issue.project, workspace=workspace, comment_html=f"<p>{text}</p>", actor=actor_user
        )
        w.comments[key] = c
        return c

    comment("on_app_admin", w.items["app_admin"], "zebra commentonadmin")
    comment("on_secret", w.items["secret"], "zebra commentonsecret")
    gone = comment("deleted", w.items["app_admin"], "zebra deletedcomment")
    gone.deleted_at = timezone.now()
    gone.save()

    def page(key, name, text, owner=admin, projects=(), **extra):
        pg = Page.objects.create(
            name=name, description_html=f"<p>{text}</p>", workspace=workspace, owned_by=owner, **extra
        )
        for p in projects:
            ProjectPage.objects.create(project=p, page=pg, workspace=workspace)
        w.pages[key] = pg
        return pg

    page("app_public", "Zebra runbook", "zebra apppublicpage", projects=[app])
    page("app_private", "Zebra private notes", "zebra appprivatepage", access=Page.PRIVATE_ACCESS, projects=[app])
    page(
        "member_private",
        "Member zebra diary",
        "zebra memberprivatepage",
        owner=member,
        access=Page.PRIVATE_ACCESS,
        projects=[app],
    )
    page("guest_own", "Guest zebra page", "zebra guestownpage", owner=guest, projects=[app])
    page("open_public", "Open zebra page", "zebra openpublicpage", projects=[opn])
    page("secret_public", "Secret zebra page", "zebra secretpublicpage", projects=[sec])
    page("archived", "Archived zebra page", "zebra archivedpage", projects=[app], archived_at=timezone.now().date())
    unlinked = page("unlinked", "Unlinked zebra page", "zebra unlinkedpage", projects=[app])
    ProjectPage.objects.filter(page=unlinked).delete()  # soft: the page left the project

    def channel(key, kind, name, members):
        ch = Channel.objects.create(workspace=workspace, kind=kind, name=name, created_by=admin)
        for user in members:
            ChannelMember.objects.create(
                channel=ch, user=user, role=ChannelMemberRole.ADMIN if user == admin else ChannelMemberRole.MEMBER
            )
        w.channels[key] = ch
        return ch

    public = channel("public", ChannelKind.PUBLIC, "general", [admin, member])
    private = channel("private", ChannelKind.PRIVATE, "leads", [admin])

    def message(key, ch, text, sender=admin):
        m = Message.objects.create(
            workspace=workspace, channel=ch, sender=sender, body_html=f"<p>{text}</p>", body_stripped=text
        )
        w.messages[key] = m
        return m

    message("public", public, "zebra publicmessage")
    message("private", private, "zebra privatemessage")
    dm, _ = Channel.objects.get_or_create_dm(workspace, admin, member)
    w.channels["dm"] = dm
    message("dm", dm, "zebra directmessage", sender=member)
    reindex()
    return w
