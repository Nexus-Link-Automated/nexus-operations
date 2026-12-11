/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { API_BASE_URL } from "@plane/constants";
import type {
  TMyWorkLogs,
  TWorkLog,
  TWorkLogPayload,
  TWorkLogRange,
  TWorkLogReport,
  TWorkLogReportQuery,
} from "@plane/types";
import { APIService } from "../api.service";

/** A refused or failed time tracking request, with the API's message and field errors. */
export class TimeLogServiceError extends Error {
  readonly status: number;
  readonly data: unknown;

  constructor(status: number, data: unknown) {
    const body = (data as { error?: unknown; detail?: unknown } | undefined) ?? {};
    const message = typeof body.error === "string" ? body.error : typeof body.detail === "string" ? body.detail : "";
    super(message || `Time tracking request failed (${status || "network error"})`);
    this.name = "TimeLogServiceError";
    this.status = status;
    this.data = data;
  }

  /** Field errors from a 400 `{field: [messages]}` (DRF's shape for the log serializer). */
  get fieldErrors(): Record<string, string[]> {
    const data = this.data;
    if (!data || typeof data !== "object" || Array.isArray(data)) return {};
    return Object.fromEntries(
      Object.entries(data as Record<string, unknown>).filter(([, value]) => Array.isArray(value))
    ) as Record<string, string[]>;
  }
}

const toTimeLogError = (error: unknown): TimeLogServiceError => {
  const response = (error as { response?: { status?: number; data?: unknown } } | undefined)?.response;
  return new TimeLogServiceError(response?.status ?? 0, response?.data);
};

const rangeParams = (range: TWorkLogRange = {}) => {
  const params: Record<string, string> = {};
  if (range.date_from) params.date_from = range.date_from;
  if (range.date_to) params.date_to = range.date_to;
  return params;
};

/**
 * Work logs on a work item, the caller's own time and a project's time report, through the web app's session routes
 * (the same paths as `/api/v1/`). Project members and admins log time; a log is changed by whoever logged it or a
 * project admin; guests read only. Every failure is thrown as a `TimeLogServiceError`.
 */
export class TimeLogService extends APIService {
  constructor(BASE_URL?: string) {
    super(BASE_URL || API_BASE_URL);
  }

  private projectPath(workspaceSlug: string, projectId: string) {
    return `/api/workspaces/${workspaceSlug}/projects/${projectId}`;
  }

  private logsPath(workspaceSlug: string, projectId: string, workItemId: string) {
    return `${this.projectPath(workspaceSlug, projectId)}/work-items/${workItemId}/worklogs/`;
  }

  private async call<T>(request: Promise<{ data?: unknown } | undefined>): Promise<T> {
    try {
      const response = await request;
      return response?.data as T;
    } catch (error) {
      throw toTimeLogError(error);
    }
  }

  /** The work item's logs, newest day first. */
  async list(workspaceSlug: string, projectId: string, workItemId: string): Promise<TWorkLog[]> {
    const rows = await this.call<TWorkLog[]>(this.get(this.logsPath(workspaceSlug, projectId, workItemId)));
    return rows ?? [];
  }

  async create(workspaceSlug: string, projectId: string, workItemId: string, data: TWorkLogPayload): Promise<TWorkLog> {
    return this.call(this.post(this.logsPath(workspaceSlug, projectId, workItemId), data));
  }

  async update(
    workspaceSlug: string,
    projectId: string,
    workItemId: string,
    logId: string,
    data: TWorkLogPayload
  ): Promise<TWorkLog> {
    return this.call(this.patch(`${this.logsPath(workspaceSlug, projectId, workItemId)}${logId}/`, data));
  }

  async remove(workspaceSlug: string, projectId: string, workItemId: string, logId: string): Promise<void> {
    await this.call(this.delete(`${this.logsPath(workspaceSlug, projectId, workItemId)}${logId}/`));
  }

  /** The caller's own time across the workspace over `range`. */
  async mine(workspaceSlug: string, range: TWorkLogRange = {}): Promise<TMyWorkLogs> {
    return this.call(this.get(`/api/workspaces/${workspaceSlug}/my-worklogs/`, { params: rangeParams(range) }));
  }

  /** The project's time over a range, per member and per work item; with `include_entries`, every entry too. */
  async report(workspaceSlug: string, projectId: string, query: TWorkLogReportQuery = {}): Promise<TWorkLogReport> {
    const params: Record<string, string> = rangeParams(query);
    if (query.member_id) params.member_id = query.member_id;
    if (query.include_entries) params.include_entries = "true";
    return this.call(this.get(`${this.projectPath(workspaceSlug, projectId)}/worklog-report/`, { params }));
  }
}
