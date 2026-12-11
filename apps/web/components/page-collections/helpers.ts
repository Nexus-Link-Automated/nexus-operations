/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { EUserPermissions } from "@plane/constants";
import { PageCollectionServiceError } from "@plane/services";
import type { TPageCollection } from "@plane/types";
// hooks
import { useUserPermissions } from "@/hooks/store/user";

type TTranslate = (key: string, params?: Record<string, unknown>) => string;

/** The collection levels a member can hold, in order. */
export const MEMBER_ACCESS_LEVELS = [0, 1, 2] as const;
export const MEMBER_ACCESS_KEYS = { 0: "view", 1: "comment", 2: "edit" } as const;

export type TCollectionAccess = {
  /** The workspace role is known. */
  isLoaded: boolean;
  /** A workspace member or admin: sees and creates collections. Workspace guests get 403 from the API. */
  canUse: boolean;
  /** A workspace admin: deletes any collection. */
  isWorkspaceAdmin: boolean;
  /** A project member or admin: files the project's pages and links pages to work items. */
  canWriteProject: boolean;
};

/** What the collection and page link endpoints allow this user, decided by their roles as the API decides it. */
export const useCollectionAccess = (workspaceSlug: string, projectId?: string): TCollectionAccess => {
  const { workspaceProjectsPermissions, getWorkspaceRoleByWorkspaceSlug } = useUserPermissions();
  const workspaceRole = Number((workspaceSlug && getWorkspaceRoleByWorkspaceSlug(workspaceSlug)) ?? 0);
  const projectRole = Number((projectId && workspaceProjectsPermissions?.[workspaceSlug]?.[projectId]) ?? 0);
  return {
    isLoaded: workspaceRole > 0,
    canUse: workspaceRole >= EUserPermissions.MEMBER,
    isWorkspaceAdmin: workspaceRole === EUserPermissions.ADMIN,
    canWriteProject: projectRole >= EUserPermissions.MEMBER,
  };
};

/** May the user rename the collection, manage its members and file pages in it? Its editors may. */
export const canEditCollection = (collection: Pick<TPageCollection, "current_user_access">) =>
  collection.current_user_access === 2;

/** May the user delete the collection? Its owner or a workspace admin may. */
export const canDeleteCollection = (
  collection: Pick<TPageCollection, "owned_by_id">,
  userId: string | undefined,
  access: Pick<TCollectionAccess, "isWorkspaceAdmin">
) => access.isWorkspaceAdmin || (!!userId && collection.owned_by_id === userId);

/** The refusal codes with their own text in the `page_collections.errors` strings. */
const KNOWN_ERROR_CODES = new Set(["NOT_PROJECT_MEMBER", "ALREADY_MEMBER", "PAGE_IN_OTHER_COLLECTION"]);

/** The API's refusal in words: a known code's own text, then the API's message, then a generic one. */
export const collectionErrorMessage = (t: TTranslate, error: unknown): string => {
  if (error instanceof PageCollectionServiceError) {
    if (error.code && KNOWN_ERROR_CODES.has(error.code)) return t(`page_collections.errors.${error.code}`);
    if (error.status === 403) return t("page_collections.errors.forbidden");
    if (error.message && error.status !== 0 && error.status < 500) return error.message;
  }
  return t("page_collections.errors.generic");
};
