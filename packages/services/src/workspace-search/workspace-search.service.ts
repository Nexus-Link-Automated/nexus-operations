/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { API_BASE_URL } from "@plane/constants";
import type {
  TWorkspaceAskResponse,
  TWorkspaceSearchErrorCode,
  TWorkspaceSearchFilters,
  TWorkspaceSearchParams,
  TWorkspaceSearchResponse,
  TWorkspaceSearchStatus,
} from "@plane/types";
import { APIService } from "../api.service";

/** A refused or failed search or question. `code` is the API's refusal code when it sent one. */
export class WorkspaceSearchServiceError extends Error {
  readonly status: number;
  readonly code: TWorkspaceSearchErrorCode | string | null;
  readonly data: unknown;

  constructor(status: number, data: unknown) {
    const body = (data as { error?: unknown; detail?: unknown; code?: unknown } | undefined) ?? {};
    const message = typeof body.error === "string" ? body.error : typeof body.detail === "string" ? body.detail : "";
    super(message || `Search request failed (${status || "network error"})`);
    this.name = "WorkspaceSearchServiceError";
    this.status = status;
    this.code = typeof body.code === "string" ? body.code : null;
    this.data = data;
  }

  /** Field errors from a 400 `{"errors": {field: [messages]}}`. */
  get fieldErrors(): Record<string, string[]> {
    const errors = (this.data as { errors?: unknown } | undefined)?.errors;
    return errors && typeof errors === "object" ? (errors as Record<string, string[]>) : {};
  }
}

const toError = (error: unknown) => {
  const response = (error as { response?: { status?: number; data?: unknown } } | undefined)?.response;
  return new WorkspaceSearchServiceError(response?.status ?? 0, response?.data);
};

/** Filters as query parameters: lists comma separated, empty ones left out. */
export function searchQueryParams(params: TWorkspaceSearchParams): Record<string, string> {
  const query: Record<string, string> = { q: params.q };
  if (params.type?.length) query.type = params.type.join(",");
  if (params.project) query.project = params.project;
  if (params.state_group?.length) query.state_group = params.state_group.join(",");
  if (params.since) query.since = params.since;
  if (params.until) query.until = params.until;
  if (params.include_archived) query.include_archived = "true";
  if (params.cursor) query.cursor = params.cursor;
  if (params.limit) query.limit = String(params.limit);
  if (params.counts) query.counts = "true";
  return query;
}

/**
 * Search across the workspace (work items, pages, messages) and ask it questions, through the web app's session
 * routes (the same paths as `/api/v1/`). Every failure is thrown as a `WorkspaceSearchServiceError`.
 */
export class WorkspaceSearchService extends APIService {
  constructor(BASE_URL?: string) {
    super(BASE_URL || API_BASE_URL);
  }

  private path(workspaceSlug: string) {
    return `/api/workspaces/${encodeURIComponent(workspaceSlug)}/workspace-search/`;
  }

  async search(workspaceSlug: string, params: TWorkspaceSearchParams): Promise<TWorkspaceSearchResponse> {
    return this.get(this.path(workspaceSlug), { params: searchQueryParams(params) })
      .then((response) => response?.data)
      .catch((error) => {
        throw toError(error);
      });
  }

  async ask(
    workspaceSlug: string,
    question: string,
    filters: Pick<TWorkspaceSearchFilters, "type" | "project"> = {}
  ): Promise<TWorkspaceAskResponse> {
    const data: Record<string, unknown> = { question };
    if (filters.type?.length) data.type = filters.type.join(",");
    if (filters.project) data.project = filters.project;
    return this.post(`${this.path(workspaceSlug)}ask/`, data)
      .then((response) => response?.data)
      .catch((error) => {
        throw toError(error);
      });
  }

  async status(workspaceSlug: string): Promise<TWorkspaceSearchStatus> {
    return this.get(`${this.path(workspaceSlug)}status/`)
      .then((response) => response?.data)
      .catch((error) => {
        throw toError(error);
      });
  }
}
