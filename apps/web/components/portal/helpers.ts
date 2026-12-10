/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { PortalServiceError } from "@plane/services";
import type { TIssueComment, TWorkItemPortal } from "@plane/types";

type TTranslate = (key: string, params?: Record<string, unknown>) => string;

/** Refusal codes the screens explain in their own words; anything else shows the API's message. */
const KNOWN_ERRORS = new Set([
  "CONTACT_EXISTS",
  "INVALID_EMAIL",
  "PORTAL_DISABLED",
  "CUSTOMER_DISABLED",
  "CONTACT_INACTIVE",
  "EMAIL_NOT_CONFIGURED",
  "INVITE_TOO_SOON",
  "INVITE_LIMIT",
  "NO_BASE_URL",
  "INVALID_LOGO_URL",
  "PROJECT_NOT_FOUND",
  "ALREADY_SHARED",
  "BOT_COMMENT",
  "FORBIDDEN",
]);

export const portalErrorMessage = (t: TTranslate, error: unknown): string => {
  if (error instanceof PortalServiceError) {
    if (error.code && KNOWN_ERRORS.has(error.code)) return t(`portal.errors.${error.code}`);
    if (error.status === 403) return t("portal.errors.FORBIDDEN");
    if (error.status === 429) return t("portal.errors.too_many_requests");
    if (error.status === 0) return t("portal.errors.network");
    return error.message;
  }
  return t("portal.errors.network");
};

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Problems with a new contact before it is sent: i18n keys by field. */
export const contactProblems = (email: string, name: string): Record<string, string> => {
  const problems: Record<string, string> = {};
  if (!email.trim()) problems.email = "portal.contacts.errors.email_required";
  else if (!EMAIL.test(email.trim()) || email.trim().length > 255)
    problems.email = "portal.contacts.errors.email_invalid";
  if (name.trim().length > 255) problems.name = "portal.contacts.errors.name_too_long";
  return problems;
};

/** A logo address is optional, and https only. */
export const logoUrlProblem = (value: string): string | null => {
  const url = value.trim();
  if (!url) return null;
  try {
    return new URL(url).protocol === "https:" ? null : "portal.settings.errors.logo_https";
  } catch {
    return "portal.settings.errors.logo_https";
  }
};

/** The name to show for a comment written in the portal (authored by the portal bot): "Portal: <contact>". */
export const portalAuthorName = (
  t: TTranslate,
  comment: Pick<TIssueComment, "id" | "external_source"> & { actor_detail?: { is_bot?: boolean } },
  portal: TWorkItemPortal | undefined
): string | null => {
  if (!comment.actor_detail?.is_bot || comment.external_source !== "portal") return null;
  const row = portal?.comments.find((c) => c.comment_id === comment.id);
  return t("portal.comments.author", { name: row?.author_name || t("portal.comments.customer") });
};
