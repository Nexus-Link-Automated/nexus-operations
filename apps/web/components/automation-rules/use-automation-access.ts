/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { EUserPermissions } from "@plane/constants";
// hooks
import { useUserPermissions } from "@/hooks/store/user";

export type TAutomationAccess = {
  /** A member or admin: sees the rules and their runs, tests them and runs them by hand. */
  canView: boolean;
  /** Creates, changes and deletes rules. */
  canManage: boolean;
};

/**
 * What the automation endpoints allow this user, decided as `plane.automation.access` decides it: for a project's
 * rules the user's own project role (a workspace admin counts as admin only while a member of the project), for the
 * workspace's rules the workspace role.
 */
export const useAutomationAccess = (workspaceSlug: string, projectId: string | null): TAutomationAccess => {
  const { workspaceProjectsPermissions, getWorkspaceRoleByWorkspaceSlug } = useUserPermissions();
  const workspaceRole = Number(getWorkspaceRoleByWorkspaceSlug(workspaceSlug) ?? 0);
  if (!projectId) {
    const canView = workspaceRole >= EUserPermissions.MEMBER;
    return { canView, canManage: canView && workspaceRole === EUserPermissions.ADMIN };
  }
  const projectRole = Number(workspaceProjectsPermissions?.[workspaceSlug]?.[projectId] ?? 0);
  const canView = projectRole >= EUserPermissions.MEMBER;
  const isAdmin =
    projectRole === EUserPermissions.ADMIN || (projectRole > 0 && workspaceRole === EUserPermissions.ADMIN);
  return { canView, canManage: canView && isAdmin };
};
