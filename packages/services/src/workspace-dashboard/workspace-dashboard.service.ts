/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { API_BASE_URL } from "@plane/constants";
import type {
  TWorkspaceDashboardLayout,
  TWorkspaceDashboardLayoutItem,
  TWorkspaceDashboardWidgetData,
  TWorkspaceDashboardWidgetDefinition,
  TWorkspaceDashboardWidgetKey,
  TWorkspaceDashboardWidgetParams,
} from "@plane/types";
import { APIService } from "../api.service";

/** A refused or failed dashboard request. `code` is the API's refusal code when it sent one. */
export class WorkspaceDashboardServiceError extends Error {
  readonly status: number;
  readonly code: string | null;
  readonly data: unknown;

  constructor(status: number, data: unknown) {
    const body = (data as { error?: unknown; detail?: unknown; code?: unknown } | undefined) ?? {};
    const message = typeof body.error === "string" ? body.error : typeof body.detail === "string" ? body.detail : "";
    super(message || `Dashboard request failed (${status || "network error"})`);
    this.name = "WorkspaceDashboardServiceError";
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

const toError = (error: unknown): WorkspaceDashboardServiceError => {
  const response = (error as { response?: { status?: number; data?: unknown } } | undefined)?.response;
  return new WorkspaceDashboardServiceError(response?.status ?? 0, response?.data);
};

/** Widget parameters as a query string: `project_ids` comma-separated, empty values left out. */
export const dashboardQuery = (params: TWorkspaceDashboardWidgetParams = {}, refresh = false) => {
  const query: Record<string, string> = {};
  for (const [name, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === "") continue;
    if (Array.isArray(value)) {
      if (value.length) query[name] = value.join(",");
    } else query[name] = String(value);
  }
  if (refresh) query.refresh = "true";
  return query;
};

/**
 * The workspace dashboard through the web app's session routes (the same paths as `/api/v1/`). Workspace admins and
 * members only; guests get 403. Every failure is thrown as a `WorkspaceDashboardServiceError`.
 */
export class WorkspaceDashboardService extends APIService {
  constructor(BASE_URL?: string) {
    super(BASE_URL || API_BASE_URL);
  }

  private path(workspaceSlug: string) {
    return `/api/workspaces/${workspaceSlug}/dashboard/`;
  }

  /** The widgets the caller may add, with their parameters. */
  async listWidgets(workspaceSlug: string): Promise<TWorkspaceDashboardWidgetDefinition[]> {
    return this.get(`${this.path(workspaceSlug)}widgets/`)
      .then((response) => (response?.data?.results as TWorkspaceDashboardWidgetDefinition[]) ?? [])
      .catch((error) => {
        throw toError(error);
      });
  }

  /** One widget's data. The server caches it for a minute per person and parameters; `refresh` recomputes. */
  async getWidgetData(
    workspaceSlug: string,
    widget: TWorkspaceDashboardWidgetKey,
    params: TWorkspaceDashboardWidgetParams = {},
    refresh = false
  ): Promise<TWorkspaceDashboardWidgetData> {
    return this.get(`${this.path(workspaceSlug)}widgets/${widget}/`, { params: dashboardQuery(params, refresh) })
      .then((response) => response?.data as TWorkspaceDashboardWidgetData)
      .catch((error) => {
        throw toError(error);
      });
  }

  /** The caller's layout, or the default one. */
  async getLayout(workspaceSlug: string): Promise<TWorkspaceDashboardLayout> {
    return this.get(`${this.path(workspaceSlug)}layout/`)
      .then((response) => response?.data as TWorkspaceDashboardLayout)
      .catch((error) => {
        throw toError(error);
      });
  }

  /** Replaces the caller's layout. */
  async saveLayout(
    workspaceSlug: string,
    widgets: TWorkspaceDashboardLayoutItem[]
  ): Promise<TWorkspaceDashboardLayout> {
    return this.put(`${this.path(workspaceSlug)}layout/`, { widgets })
      .then((response) => response?.data as TWorkspaceDashboardLayout)
      .catch((error) => {
        throw toError(error);
      });
  }

  /** Back to the default layout. */
  async resetLayout(workspaceSlug: string): Promise<TWorkspaceDashboardLayout> {
    return this.delete(`${this.path(workspaceSlug)}layout/`)
      .then((response) => response?.data as TWorkspaceDashboardLayout)
      .catch((error) => {
        throw toError(error);
      });
  }
}
