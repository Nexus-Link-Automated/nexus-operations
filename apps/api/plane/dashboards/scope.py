# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""What a viewer's dashboard may count: the projects they are an active member of, and in each, which work items.

The rule, the same for every widget (see README.md):

- Only projects the viewer is an active member of, that are neither archived nor deleted. A workspace admin gets no
  other project's numbers; Plane's own analytics work the same way.
- In a project where the viewer is a guest and the project has not turned on `guest_view_all_features`, only work
  items the viewer created count (Plane's "restricted guest" rule); everything hanging off a work item (time logs,
  coding jobs, customer links) follows its work item.
- Other people's time logs count only in projects where the viewer is an admin: a project admin, or a workspace
  admin who is a member of the project (Plane's `is_project_or_workspace_admin`). Elsewhere, the viewer's own only.

Built with one query per request; widgets then filter by project id, so no aggregation joins the members table
(a join there would multiply rows).
"""

from __future__ import annotations

import hashlib
import uuid
from dataclasses import dataclass, field
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from django.db.models import Q

from plane.app.permissions.base import ROLE
from plane.db.models import ProjectMember, Workspace, WorkspaceMember


@dataclass(frozen=True)
class ViewerScope:
    user_id: uuid.UUID
    workspace_id: uuid.UUID
    slug: str
    timezone_name: str
    workspace_role: int
    # Projects where every work item counts.
    full: frozenset = field(default_factory=frozenset)
    # Projects where only the work items the viewer created count.
    restricted: frozenset = field(default_factory=frozenset)
    # Projects where the viewer may see everyone's time logs.
    admin: frozenset = field(default_factory=frozenset)
    # Project id -> {"name", "identifier"}, for labels.
    projects: dict = field(default_factory=dict, compare=False, hash=False)

    @property
    def tz(self) -> ZoneInfo:
        try:
            return ZoneInfo(self.timezone_name or "UTC")
        except (ZoneInfoNotFoundError, ValueError):
            return ZoneInfo("UTC")

    @property
    def is_workspace_admin(self) -> bool:
        return self.workspace_role == ROLE.ADMIN.value

    @property
    def project_ids(self) -> frozenset:
        return self.full | self.restricted

    def narrowed(self, project_ids) -> ViewerScope:
        """The same viewer limited to `project_ids` (None: no limit). Ids the viewer cannot see just drop out."""
        if project_ids is None:
            return self
        wanted = frozenset(project_ids)
        return ViewerScope(
            user_id=self.user_id,
            workspace_id=self.workspace_id,
            slug=self.slug,
            timezone_name=self.timezone_name,
            workspace_role=self.workspace_role,
            full=self.full & wanted,
            restricted=self.restricted & wanted,
            admin=self.admin & wanted,
            projects={pk: value for pk, value in self.projects.items() if pk in wanted},
        )

    def issue_q(self, prefix: str = "") -> Q:
        """Work items this viewer may count. `prefix` reaches the work item from another model, e.g. "issue__"."""
        parts = []
        if self.full:
            parts.append(Q(**{f"{prefix}project_id__in": list(self.full)}))
        if self.restricted:
            parts.append(
                Q(**{f"{prefix}project_id__in": list(self.restricted), f"{prefix}created_by_id": self.user_id})
            )
        if not parts:
            # Matches nothing, without an empty IN that would make Django skip the query (or a subquery) entirely.
            return Q(**{f"{prefix}pk__isnull": True})
        q = parts[0]
        for part in parts[1:]:
            q |= part
        return q

    def time_log_q(self) -> Q:
        """Time logs this viewer may count, on top of `issue_q("issue__")`: everyone's where admin, else their own."""
        q = Q(logged_by_id=self.user_id)
        if self.admin:
            q |= Q(project_id__in=list(self.admin))
        return q

    def project_label(self, project_id) -> str:
        project = self.projects.get(project_id)
        return project["name"] if project else ""

    def fingerprint(self) -> str:
        """Changes whenever what the viewer may see changes, so a cached result never outlives a permission change."""
        parts = [
            str(self.user_id),
            str(self.workspace_id),
            self.timezone_name,
            str(self.workspace_role),
            ",".join(sorted(map(str, self.full))),
            ",".join(sorted(map(str, self.restricted))),
            ",".join(sorted(map(str, self.admin))),
        ]
        return hashlib.sha256("|".join(parts).encode()).hexdigest()[:24]


def viewer_scope(user, workspace: Workspace) -> ViewerScope:
    """The viewer's scope in `workspace`. Two queries: their workspace role and their project memberships."""
    workspace_role = (
        WorkspaceMember.objects.filter(workspace=workspace, member=user, is_active=True)
        .values_list("role", flat=True)
        .first()
    ) or 0
    memberships = ProjectMember.objects.filter(
        workspace=workspace,
        member=user,
        is_active=True,
        project__archived_at__isnull=True,
        project__deleted_at__isnull=True,
    ).values_list("project_id", "role", "project__guest_view_all_features", "project__name", "project__identifier")
    full, restricted, admin, projects = set(), set(), set(), {}
    for project_id, role, guest_view_all, name, identifier in memberships:
        projects[project_id] = {"name": name, "identifier": identifier}
        if role == ROLE.GUEST.value and not guest_view_all:
            restricted.add(project_id)
        else:
            full.add(project_id)
        if role == ROLE.ADMIN.value or workspace_role == ROLE.ADMIN.value:
            admin.add(project_id)
    return ViewerScope(
        user_id=user.id,
        workspace_id=workspace.id,
        slug=workspace.slug,
        timezone_name=workspace.timezone or "UTC",
        workspace_role=workspace_role,
        full=frozenset(full),
        restricted=frozenset(restricted),
        admin=frozenset(admin),
        projects=projects,
    )
