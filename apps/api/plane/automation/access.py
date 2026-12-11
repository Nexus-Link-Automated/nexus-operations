# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Who may see and do what with automation rules. Shared by the public API and the web app's routes.

- Not an active member of the workspace in the URL: 403 (the view's permission class), as everywhere in Plane.
- A project, rule, run or work item that is not in that workspace (or project, or rule): 404.
- Project rules: active project members and admins see them, their runs and the types, and may test and run them by
  hand. Project admins (or workspace admins who are members of the project) create, change and delete them.
- Workspace rules: workspace members see, test and run them; workspace admins create, change and delete them.
- Guests have no access (403).
- Customer data in a run (a customer request's or customer's name) is shown to workspace admins only.
"""

from dataclasses import dataclass
from functools import cached_property

from plane.api.views.issue import guest_cannot_view_issue, is_project_or_workspace_admin
from plane.app.permissions.base import ROLE
from plane.automation.exceptions import Forbidden, NotFound
from plane.db.models import Issue, Project, ProjectMember, Workspace, WorkspaceMember


@dataclass
class RuleAccess:
    user: object
    slug: str
    workspace: Workspace
    project: Project | None
    role: int

    @cached_property
    def is_admin(self) -> bool:
        if self.project is None:
            return self.role == ROLE.ADMIN.value
        return is_project_or_workspace_admin(self.user.id, self.project.id, self.slug)

    @cached_property
    def is_workspace_admin(self) -> bool:
        """Workspace admins (only) see customer data, such as a customer request's name in a run's event."""
        if self.project is None:
            return self.role == ROLE.ADMIN.value
        return WorkspaceMember.objects.filter(
            workspace=self.workspace, member=self.user, is_active=True, role=ROLE.ADMIN.value
        ).exists()

    def require_member(self):
        if self.role < ROLE.MEMBER.value:
            raise Forbidden("Guests cannot see automations.")

    def require_admin(self):
        self.require_member()
        if not self.is_admin:
            raise Forbidden(
                "Only workspace admins can change workspace automations."
                if self.project is None
                else "Only project admins can change this project's automations."
            )

    def visible_issue(self, issue_id) -> Issue:
        queryset = Issue.issue_objects.filter(pk=issue_id, workspace=self.workspace)
        if self.project is not None:
            queryset = queryset.filter(project=self.project)
        issue = queryset.select_related("project", "workspace", "state").first()
        if issue is None:
            raise NotFound("Work item not found.")
        member = ProjectMember.objects.filter(
            project_id=issue.project_id, member=self.user, is_active=True
        ).values_list("role", flat=True)
        role = member.first()
        if role is None or guest_cannot_view_issue(self.user.id, issue, self.slug):
            raise NotFound("Work item not found.")
        return issue


def rule_access(user, slug: str, project_id=None) -> RuleAccess:
    workspace = Workspace.objects.filter(slug=slug).first()
    if workspace is None:
        raise NotFound("Workspace not found.")
    if project_id is None:
        role = (
            WorkspaceMember.objects.filter(workspace=workspace, member=user, is_active=True)
            .values_list("role", flat=True)
            .first()
        )
        if role is None:
            raise Forbidden("You are not a member of this workspace.")
        access = RuleAccess(user=user, slug=slug, workspace=workspace, project=None, role=role)
        access.require_member()
        return access
    project = Project.objects.filter(pk=project_id, workspace=workspace, archived_at__isnull=True).first()
    if project is None:
        raise NotFound("Project not found.")
    role = (
        ProjectMember.objects.filter(project=project, member=user, is_active=True)
        .values_list("role", flat=True)
        .first()
    )
    if role is None:
        raise Forbidden("You are not a member of this project.")
    access = RuleAccess(user=user, slug=slug, workspace=workspace, project=project, role=role)
    access.require_member()
    return access
