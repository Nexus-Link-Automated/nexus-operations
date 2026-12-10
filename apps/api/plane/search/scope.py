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
- a page is reached through a project it is in (an active link), with the same membership and guest rules,
  a guest seeing only their own pages unless the project lets guests see everything;
- a private page only by its owner, workspace admins included;
- deleted pages never; archived pages only when asked for.

Messages are Nexus Messages' own rule (`plane.chat.permissions.visible_channels`): the channels and DMs the reader is
in, and public channels for workspace members and admins.
"""

from dataclasses import dataclass, field

from django.db.models import Exists, OuterRef, Q

from plane.app.permissions.base import ROLE
from plane.db.models import Page, ProjectMember, ProjectPage, StateGroup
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


def _pages(reader: Reader, include_archived: bool) -> Q:
    links = ProjectPage.objects.filter(page_id=OuterRef("page_id"), deleted_at__isnull=True)
    owner = Q(page__owned_by_id=reader.user.id)
    visible = Exists(links.filter(project_id__in=reader.full_projects)) | (
        Exists(links.filter(project_id__in=reader.own_only_projects)) & owner
    )
    live = Q(page__isnull=False, page__deleted_at__isnull=True, page__workspace_id=reader.workspace.id) & (
        Q(page__access=Page.PUBLIC_ACCESS) | owner
    )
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
