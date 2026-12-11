/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { EUserPermissions } from "@plane/constants";
import { PlanningServiceError } from "@plane/services";
import type { TPlanningProgress, TPlanningWorkItem } from "@plane/types";
// hooks
import { useUser, useUserPermissions } from "@/hooks/store/user";

export type TTranslate = (key: string, params?: Record<string, unknown>) => string;

export type TPlanningAccess = {
  /** The role is known. Until then nothing is gated open or closed. */
  isLoaded: boolean;
  /** Any member, guests included: reads. */
  canRead: boolean;
  /** A member or admin: creates, edits, links and unlinks. Guests get 403 from the API. */
  canEdit: boolean;
  /** An admin: also deletes what others created. */
  isAdmin: boolean;
  /** Who may delete a row: its creator or an admin, as the API decides. */
  canDelete: (createdBy: string | null | undefined) => boolean;
};

const access = (role: number, userId: string | undefined): TPlanningAccess => ({
  isLoaded: role > 0,
  canRead: role >= EUserPermissions.GUEST,
  canEdit: role >= EUserPermissions.MEMBER,
  isAdmin: role >= EUserPermissions.ADMIN,
  canDelete: (createdBy) =>
    role >= EUserPermissions.ADMIN || (role >= EUserPermissions.MEMBER && !!createdBy && createdBy === userId),
});

/** What the release and initiative endpoints allow this user, by the workspace role, as the API decides it. */
export const useWorkspacePlanningAccess = (workspaceSlug: string | undefined): TPlanningAccess => {
  const { getWorkspaceRoleByWorkspaceSlug } = useUserPermissions();
  const { data: currentUser } = useUser();
  const role = Number((workspaceSlug && getWorkspaceRoleByWorkspaceSlug(workspaceSlug)) ?? 0);
  return access(role, currentUser?.id);
};

/** What the milestone endpoints allow this user, by the project role, as the API decides it. */
export const useProjectPlanningAccess = (
  workspaceSlug: string | undefined,
  projectId: string | undefined
): TPlanningAccess => {
  const { getProjectRoleByWorkspaceSlugAndProjectId } = useUserPermissions();
  const { data: currentUser } = useUser();
  const role = Number(
    (workspaceSlug && projectId && getProjectRoleByWorkspaceSlugAndProjectId(workspaceSlug, projectId)) ?? 0
  );
  return access(role, currentUser?.id);
};

/** The API's refusal in words: a known code's own text, then the API's message, then a generic one. */
export const planningErrorMessage = (t: TTranslate, error: unknown): string => {
  if (error instanceof PlanningServiceError) {
    if (error.code === "NO_WORK_ITEMS") return t("planning.errors.NO_WORK_ITEMS");
    if (error.status === 403) return t("planning.errors.forbidden");
    if (error.status === 404) return t("planning.errors.not_found");
    if (error.message && error.status !== 0 && error.status < 500) return error.message;
  }
  return t("planning.errors.generic");
};

/** Done (completed or cancelled) as a whole percentage of the total, 0 when there is nothing. */
export const progressPercent = (progress: TPlanningProgress | undefined): number => {
  if (!progress || progress.total <= 0) return 0;
  return Math.round(((progress.completed + progress.cancelled) / progress.total) * 100);
};

/** "NX-12". */
export const workItemKey = (item: Pick<TPlanningWorkItem, "project_identifier" | "sequence_id">) =>
  `${item.project_identifier}-${item.sequence_id}`;

const escapeHtml = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Plain text from a form as the HTML the API stores: one paragraph per line. */
export const textToHtml = (text: string) => {
  if (!text.trim()) return "<p></p>";
  return text
    .trim()
    .split(/\r?\n/)
    .map((line) => `<p>${escapeHtml(line)}</p>`)
    .join("");
};

/** A date input's value as the API takes it: YYYY-MM-DD, or null when empty. */
export const dateOrNull = (value: string) => (value.trim() ? value.trim() : null);

/** True when `end` is before `start` (both YYYY-MM-DD; an empty one never conflicts). */
export const isBefore = (end: string, start: string) => !!end && !!start && end < start;
