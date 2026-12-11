# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Who may see and do what. Shared by the public API and the web app's routes.

- Not an active member of the workspace in the URL: 403 (the view's permission class), as everywhere in Plane.
- A project, channel, work item or suggestion id that is not in that workspace (or project): 404.
- Not an active member of the project: 403.
- Channels (their settings, health and message log): project admins (and workspace admins who are in the project).
  Bot members may read them but never change them: a channel holds mailbox credentials.
- Suggestions on intake items: members and admins read, apply, dismiss and refresh them; guests cannot.
"""

from dataclasses import dataclass
from functools import cached_property

from plane.api.views.issue import is_project_or_workspace_admin
from plane.app.permissions.base import ROLE
from plane.db.models import IntakeIssue, Project, ProjectMember
from plane.inbound.exceptions import Forbidden, NotFound


@dataclass
class ProjectAccess:
    user: object
    slug: str
    project: Project
    role: int

    @property
    def can_write(self) -> bool:
        return self.role >= ROLE.MEMBER.value

    @cached_property
    def is_admin(self) -> bool:
        return is_project_or_workspace_admin(self.user.id, self.project.id, self.slug)

    def require_admin(self):
        if not self.is_admin:
            raise Forbidden("Only project admins can manage intake channels.")

    def require_channel_writer(self):
        self.require_admin()
        if self.user.is_bot:
            raise Forbidden("Bot members cannot change intake channels.", code="BOT_NOT_ALLOWED")

    def require_member(self):
        if not self.can_write:
            raise Forbidden("Guests cannot see or decide triage suggestions.")

    def intake_issue(self, issue_id) -> IntakeIssue:
        found = (
            IntakeIssue.objects.select_related("issue")
            .filter(project=self.project, issue_id=issue_id, issue__deleted_at__isnull=True)
            .first()
        )
        if found is None:
            raise NotFound("Intake work item not found.")
        return found


def project_access(user, slug: str, project_id) -> ProjectAccess:
    project = Project.objects.filter(pk=project_id, workspace__slug=slug, archived_at__isnull=True).first()
    if project is None:
        raise NotFound("Project not found.")
    role = (
        ProjectMember.objects.filter(project=project, member=user, is_active=True)
        .values_list("role", flat=True)
        .first()
    )
    if role is None:
        raise Forbidden("You are not a member of this project.")
    return ProjectAccess(user=user, slug=slug, project=project, role=role)
