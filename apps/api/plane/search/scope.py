# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Who may find what. Checked on every search, against the live tables, never against the index.

Work items and their comments follow Plane's work item list:
- only projects the reader is an active member of, that are neither archived nor deleted;
- members and admins see every item there;
- a guest sees only the items they created, unless the project lets guests see everything
  (`guest_view_all_features`);
- deleted items and comments never; archived items only when asked for (`include_archived`);
- drafts and intake items still waiting for triage never (they are not work items yet).

Pages follow Plane's page permission:
- a project page is reached through a project it is in (an active link), with the same membership and guest rules,
  a guest seeing only their own pages unless the project lets guests see everything;
- a workspace page (`is_global`, the API's wiki, `plane.nexus.views.page.wiki_pages`) by workspace members and
  admins, never guests: their own, and public ones not filed in a collection hidden from the reader (a private
  collection shows its pages to its owner and members only);
- a private page only by its owner, workspace admins included;
- a page under a private page the reader does not own never, however its own access is set (unless it is the
  reader's own): a sub-page is part of its parent (Plane's web app only ever opens top-level pages);
- deleted pages never; archived pages only when asked for.

Messages are Nexus Messages' own rule (`plane.chat.permissions.visible_channels`): the channels and DMs the reader is
in, and public channels for workspace members and admins.
"""

from dataclasses import dataclass, field

from django.db.models import Exists, OuterRef, Q
from django.db.models.expressions import RawSQL

from plane.app.permissions.base import ROLE
from plane.db.models import Page, ProjectMember, ProjectPage, StateGroup
from plane.nexus.models.page import COLLECTION_PUBLIC, Collection, CollectionMember, PageCollection
from plane.search.models import DocumentKind


@dataclass
class Reader:
    user: object
    workspace: object
    role: int | None
    # Projects where the reader sees every work item and page, and projects where a guest sees only their own.
    full_projects: list = field(default_factory=list)
    own_only_projects: list = field(default_factory=list)

    @property
    def project_ids(self):
        return self.full_projects + self.own_only_projects


def reader_for(user, workspace, role) -> Reader:
    rows = ProjectMember.objects.filter(
        member=user,
        is_active=True,
        workspace=workspace,
        project__archived_at__isnull=True,
        project__deleted_at__isnull=True,
    ).values_list("project_id", "role", "project__guest_view_all_features")
    reader = Reader(user=user, workspace=workspace, role=role)
    for project_id, project_role, guests_see_all in rows:
        if project_role > ROLE.GUEST.value or guests_see_all:
            reader.full_projects.append(project_id)
        else:
            reader.own_only_projects.append(project_id)
    return reader


def _work_items(reader: Reader, include_archived: bool) -> Q:
    visible = Q(issue__project_id__in=reader.full_projects) | Q(
        issue__project_id__in=reader.own_only_projects, issue__created_by_id=reader.user.id
    )
    live = Q(
        issue__isnull=False,
        issue__deleted_at__isnull=True,
        issue__is_draft=False,
        issue__workspace_id=reader.workspace.id,
    ) & ~Q(issue__state__group=StateGroup.TRIAGE.value)
    if not include_archived:
        live &= Q(issue__archived_at__isnull=True)
    return live & visible


def _under_hidden_page(reader: Reader):
    """Pages below a private page the reader does not own, at any depth."""
    return RawSQL(
        f"""
        WITH RECURSIVE hidden AS (
            SELECT id FROM {Page._meta.db_table}
            WHERE workspace_id = %s AND access = %s AND owned_by_id IS DISTINCT FROM %s
            UNION
            SELECT child.id FROM {Page._meta.db_table} child JOIN hidden ON child.parent_id = hidden.id
        )
        SELECT id FROM hidden
        """,
        (reader.workspace.id, Page.PRIVATE_ACCESS, reader.user.id),
    )


def _wiki_pages(reader: Reader) -> Q:
    """Workspace pages, as the API's wiki shows them (`plane.nexus.views.page.wiki_pages`, `WikiPermission`)."""
    if reader.role is None or reader.role < ROLE.MEMBER.value:
        return Q(pk__in=[])
    visible_collections = Collection.objects.filter(workspace_id=reader.workspace.id).filter(
        Q(access=COLLECTION_PUBLIC)
        | Q(owned_by_id=reader.user.id)
        | Exists(CollectionMember.objects.filter(collection_id=OuterRef("pk"), member_id=reader.user.id))
    )
    in_hidden_collection = Exists(
        PageCollection.objects.filter(page_id=OuterRef("page_id")).exclude(
            collection_id__in=visible_collections.values("pk")
        )
    )
    return Q(page__is_global=True) & (
        Q(page__owned_by_id=reader.user.id) | (Q(page__access=Page.PUBLIC_ACCESS) & ~in_hidden_collection)
    )


def _pages(reader: Reader, include_archived: bool) -> Q:
    links = ProjectPage.objects.filter(page_id=OuterRef("page_id"), deleted_at__isnull=True)
    owner = Q(page__owned_by_id=reader.user.id)
    in_projects = Exists(links.filter(project_id__in=reader.full_projects)) | (
        Exists(links.filter(project_id__in=reader.own_only_projects)) & owner
    )
    visible = in_projects | _wiki_pages(reader)
    live = Q(page__isnull=False, page__deleted_at__isnull=True, page__workspace_id=reader.workspace.id) & (
        Q(page__access=Page.PUBLIC_ACCESS) | owner
    )
    # The reader's own pages stay theirs wherever they were filed.
    live &= owner | ~Q(page_id__in=_under_hidden_page(reader))
    if not include_archived:
        live &= Q(page__archived_at__isnull=True)
    return live & visible


def visible_documents(reader: Reader, *, include_archived=False, kinds=None) -> Q:
    """The `SearchDocument` rows the reader may see, as a filter. `kinds` limits it to some document kinds."""
    kinds = set(kinds or DocumentKind.values)
    allowed = Q(pk__in=[])
    if DocumentKind.WORK_ITEM in kinds:
        allowed |= Q(kind=DocumentKind.WORK_ITEM) & _work_items(reader, include_archived)
    if DocumentKind.COMMENT in kinds:
        allowed |= Q(kind=DocumentKind.COMMENT, comment__isnull=False, comment__deleted_at__isnull=True) & _work_items(
            reader, include_archived
        )
    if DocumentKind.PAGE in kinds:
        allowed |= Q(kind=DocumentKind.PAGE) & _pages(reader, include_archived)
    return Q(workspace_id=reader.workspace.id) & allowed
