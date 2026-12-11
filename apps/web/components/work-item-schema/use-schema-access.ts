/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { EUserPermissions } from "@plane/constants";
// hooks
import { useUserPermissions } from "@/hooks/store/user";

export type TWorkItemSchemaAccess = {
  /** A workspace admin: writes the type, property and relation definition catalogue and workspace templates. */
  canEditCatalogue: boolean;
  /** A project admin, or a workspace admin who is a member of the project: imports and removes types, writes the
   * project's templates and switches types on or off. */
  canManageProject: boolean;
  /** A project member or admin: sets custom property values and relations on work items. */
  canEditValues: boolean;
  /** Any member of the project, guests included. */
  canRead: boolean;
};

/**
 * What the work item type endpoints allow this user, decided as the API decides it: the catalogue needs a workspace
 * admin, a project's types and templates need a project admin (`ProjectAdminPermission`, which counts a workspace admin
 * who is in the project), values need a project member. Uses the user's own project role.
 */
export const useWorkItemSchemaAccess = (
  workspaceSlug: string,
  projectId: string | null | undefined
): TWorkItemSchemaAccess => {
  const { workspaceProjectsPermissions, getWorkspaceRoleByWorkspaceSlug } = useUserPermissions();
  const projectRole = projectId ? Number(workspaceProjectsPermissions?.[workspaceSlug]?.[projectId] ?? 0) : 0;
  const workspaceRole = Number(getWorkspaceRoleByWorkspaceSlug(workspaceSlug) ?? 0);
  const isWorkspaceAdmin = workspaceRole === EUserPermissions.ADMIN;
  return {
    canEditCatalogue: isWorkspaceAdmin,
    canManageProject: projectRole === EUserPermissions.ADMIN || (projectRole > 0 && isWorkspaceAdmin),
    canEditValues: projectRole >= EUserPermissions.MEMBER,
    canRead: projectRole > 0,
  };
};
