# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Who may see and do what with SLA policies and timers. Shared by the public API and the web app's routes.

- Not an active member of the workspace in the URL: 403, as everywhere in Plane. Guests: 403 (no SLA data at all;
  customers may be guests of the workspace).
- Policies: members read them; workspace admins create, change, reorder and delete them.
- Timers on a work item: members who can see the work item (active project members). The customer and request
  names are shown to workspace admins only, as customer data is admin-only (`plane.nexus`).
- The workspace's timer list, report and CSV export: workspace admins (they are about every customer).
- A project, work item, policy or timer that is not in the workspace (or project): 404.
"""

from dataclasses import dataclass

from plane.api.views.issue import guest_cannot_view_issue
from plane.app.permissions.base import ROLE
from plane.db.models import Issue, Project, ProjectMember, Workspace, WorkspaceMember
from plane.sla.exceptions import Forbidden, NotFound


@dataclass
class SLAAccess:
    user: object
    slug: str
    workspace: Workspace
    role: int

    @property
    def is_admin(self) -> bool:
        return self.role >= ROLE.ADMIN.value

    def require_admin(self, message="Only workspace admins can do this."):
        if not self.is_admin:
            raise Forbidden(message)

    def project(self, project_id) -> Project:
        project = Project.objects.filter(pk=project_id, workspace=self.workspace, archived_at__isnull=True).first()
        if project is None:
            raise NotFound("Project not found.")
        if not ProjectMember.objects.filter(
            project=project, member=self.user, is_active=True, role__gte=ROLE.MEMBER.value
        ).exists():
            raise NotFound("Project not found.")
        return project

    def visible_issue(self, project, issue_id) -> Issue:
        issue = (
            Issue.issue_objects.filter(pk=issue_id, project=project, workspace=self.workspace)
            .select_related("project")
            .first()
        )
        if issue is None or guest_cannot_view_issue(self.user.id, issue, self.slug):
            raise NotFound("Work item not found.")
        return issue

    def visible_project_ids(self) -> set:
        return {
            str(pk)
            for pk in ProjectMember.objects.filter(
                member=self.user, workspace=self.workspace, is_active=True, role__gte=ROLE.MEMBER.value
            ).values_list("project_id", flat=True)
        }


def sla_access(user, slug: str) -> SLAAccess:
    workspace = Workspace.objects.filter(slug=slug).first()
    if workspace is None:
        raise NotFound("Workspace not found.")
    role = (
        WorkspaceMember.objects.filter(workspace=workspace, member=user, is_active=True)
        .values_list("role", flat=True)
        .first()
    )
    if role is None:
        raise Forbidden("You are not a member of this workspace.")
    if role < ROLE.MEMBER.value:
        raise Forbidden("Guests cannot see SLAs.")
    return SLAAccess(user=user, slug=slug, workspace=workspace, role=role)
