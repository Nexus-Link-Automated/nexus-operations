/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { TPortalStatus } from "@plane/types";

/** A refused or failed portal call, from either side. `code` is the API's refusal code when it sent one. */
export class PortalServiceError extends Error {
  readonly status: number;
  readonly code: string | null;

  constructor(status: number, data: unknown) {
    const body = (data as { error?: unknown; detail?: unknown; code?: unknown } | undefined) ?? {};
    const message = typeof body.error === "string" ? body.error : typeof body.detail === "string" ? body.detail : "";
    super(message || `Portal request failed (${status || "network error"})`);
    this.name = "PortalServiceError";
    this.status = status;
    this.code = typeof body.code === "string" ? body.code : null;
  }
}

export const toPortalError = (error: unknown): PortalServiceError => {
  const response = (error as { response?: { status?: number; data?: unknown } } | undefined)?.response;
  return new PortalServiceError(response?.status ?? 0, response?.data);
};

export const PORTAL_STATUSES: readonly TPortalStatus[] = ["received", "in_progress", "done", "closed"];

/** The i18n key of a portal status; anything unknown reads as Received. */
export const portalStatusKey = (status: string): string =>
  `portal.status.${(PORTAL_STATUSES as readonly string[]).includes(status) ? status : "received"}`;

/** The sign-in token from a link's fragment (`#token=...`). Kept out of the query string so it never reaches server
 * logs or a Referer header. */
export const tokenFromHash = (hash: string): string | null => {
  const params = new URLSearchParams(hash.replace(/^#/, ""));
  const token = params.get("token");
  return token && /^[\w-]{10,128}$/.test(token) ? token : null;
};

/**
 * Take a sign-in link's token from the address bar and wipe it, on the link's landing page only (`.../verify`). The
 * fragment is replaced in the current history entry (keeping the router's state), so neither the address bar, the
 * back button nor a bookmark keeps the token. Returns null when there is none (or it is malformed).
 */
export const consumeSignInToken = (
  win: { location: Pick<Location, "hash" | "pathname" | "search">; history: Pick<History, "state" | "replaceState"> }
): string | null => {
  const { hash, pathname, search } = win.location;
  if (!/\/verify\/?$/.test(pathname) || !hash) return null;
  win.history.replaceState(win.history.state, "", `${pathname}${search}`);
  return tokenFromHash(hash);
};

/** What to show a signed-out visitor after a failed call: the session ended (sign in again) or something else. */
export const isSignedOut = (error: unknown): boolean => error instanceof PortalServiceError && error.status === 401;

/** A plain-text title and description a contact may send. */
export const portalRequestProblems = (title: string, description: string): Record<string, string> => {
  const problems: Record<string, string> = {};
  if (!title.trim()) problems.title = "required";
  else if (title.trim().length > 255) problems.title = "too_long";
  if (description.length > 20000) problems.description = "too_long";
  return problems;
};
