/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { API_BASE_URL } from "@plane/constants";
import type {
  TSlaBadge,
  TSlaErrorCode,
  TSlaPolicy,
  TSlaPolicyWrite,
  TSlaReport,
  TSlaReportQuery,
  TSlaTimer,
  TSlaTimerFilter,
} from "@plane/types";
import { APIService } from "../api.service";

/** A refused or failed SLA request. `code` is the API's refusal code when it sent one. */
export class SlaServiceError extends Error {
  readonly status: number;
  readonly code: TSlaErrorCode | string | null;
  readonly data: unknown;

  constructor(status: number, data: unknown) {
    const body = (data as { error?: unknown; detail?: unknown; code?: unknown } | undefined) ?? {};
    const message = typeof body.error === "string" ? body.error : typeof body.detail === "string" ? body.detail : "";
    super(message || `SLA request failed (${status || "network error"})`);
    this.name = "SlaServiceError";
    this.status = status;
    this.code = typeof body.code === "string" ? body.code : null;
    this.data = data;
  }

  /** What is wrong, by field (`match.priorities`, `business_hours`, `pause_states[0]`), each as one string. */
  get fieldErrors(): Record<string, string> {
    const errors = (this.data as { errors?: unknown } | undefined)?.errors;
    if (!errors || typeof errors !== "object") return {};
    return Object.fromEntries(
      Object.entries(errors as Record<string, unknown>).map(([key, value]) => [
        key,
        Array.isArray(value) ? value.map(String).join(" ") : String(value),
      ])
    );
  }
}

export function toSlaError(error: unknown): SlaServiceError {
  if (error instanceof SlaServiceError) return error;
  const response = (error as { response?: { status?: number; data?: unknown } } | undefined)?.response;
  return new SlaServiceError(response?.status ?? 0, response?.data);
}

type TPaginated<T> = { results: T[]; next_cursor?: string; next_page_results?: boolean };

/** A page of timers and the cursor of the next page, or null on the last. */
export type TSlaTimerPage = { results: TSlaTimer[]; nextCursor: string | null };

export type TSlaTimerQuery = {
  status?: TSlaTimerFilter;
  policy_id?: string;
  customer_id?: string;
  customer_request_id?: string;
  work_item_id?: string;
  project_id?: string;
  cursor?: string | null;
  perPage?: number;
};

const queryParams = (query: Record<string, unknown>): Record<string, string | number> => {
  const params: Record<string, string | number> = {};
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === "") continue;
    params[key === "perPage" ? "per_page" : key] = value as string | number;
  }
  return params;
};

/**
 * SLA policies, timers and the report, through the web app's session routes (the same paths as `/api/v1/`). Every
 * failure is thrown as an `SlaServiceError`.
 */
export class SlaService extends APIService {
  constructor(BASE_URL?: string) {
    super(BASE_URL || API_BASE_URL);
  }

  private async call<T>(request: Promise<{ data?: unknown } | undefined>): Promise<T> {
    try {
      const response = await request;
      return response?.data as T;
    } catch (error) {
      throw toSlaError(error);
    }
  }

  private withParams(params: Record<string, string | number>) {
    return Object.keys(params).length ? { params } : undefined;
  }

  /** The workspace's policies in the order they are tried. Members and admins. */
  async listPolicies(workspaceSlug: string): Promise<TSlaPolicy[]> {
    return (await this.call<TSlaPolicy[]>(this.get(`/api/workspaces/${workspaceSlug}/sla-policies/`))) ?? [];
  }

  async createPolicy(workspaceSlug: string, data: Partial<TSlaPolicyWrite>): Promise<TSlaPolicy> {
    return this.call(this.post(`/api/workspaces/${workspaceSlug}/sla-policies/`, data));
  }

  async updatePolicy(workspaceSlug: string, policyId: string, data: Partial<TSlaPolicyWrite>): Promise<TSlaPolicy> {
    return this.call(this.patch(`/api/workspaces/${workspaceSlug}/sla-policies/${policyId}/`, data));
  }

  async deletePolicy(workspaceSlug: string, policyId: string): Promise<void> {
    await this.call(this.delete(`/api/workspaces/${workspaceSlug}/sla-policies/${policyId}/`));
  }

  /** Every policy of the workspace, in the new order. Resolves with the policies in that order. */
  async reorderPolicies(workspaceSlug: string, policyIds: string[]): Promise<TSlaPolicy[]> {
    return this.call(this.post(`/api/workspaces/${workspaceSlug}/sla-policies/reorder/`, { policy_ids: policyIds }));
  }

  /** A page of the workspace's timers, newest first. Workspace admins. */
  async listTimers(workspaceSlug: string, query: TSlaTimerQuery = {}): Promise<TSlaTimerPage> {
    const page = await this.call<TPaginated<TSlaTimer>>(
      this.get(`/api/workspaces/${workspaceSlug}/sla/timers/`, this.withParams(queryParams(query)))
    );
    return {
      results: page?.results ?? [],
      nextCursor: page?.next_page_results && page.next_cursor ? page.next_cursor : null,
    };
  }

  /** One timer with its warnings and breaches. Workspace admins. */
  async getTimer(workspaceSlug: string, timerId: string): Promise<TSlaTimer> {
    return this.call(this.get(`/api/workspaces/${workspaceSlug}/sla/timers/${timerId}/`));
  }

  /** The timers of the customer requests a work item is linked to, most urgent first. */
  async getWorkItemTimers(workspaceSlug: string, projectId: string, workItemId: string): Promise<TSlaTimer[]> {
    return (
      (await this.call<TSlaTimer[]>(
        this.get(`/api/workspaces/${workspaceSlug}/projects/${projectId}/work-items/${workItemId}/sla/`)
      )) ?? []
    );
  }

  /** The most urgent clock per work item (only those with a timer), for list views. Up to 200 ids. */
  async getBadges(workspaceSlug: string, projectId: string, workItemIds: string[]): Promise<Record<string, TSlaBadge>> {
    if (workItemIds.length === 0) return {};
    return (
      (await this.call<Record<string, TSlaBadge>>(
        this.get(`/api/workspaces/${workspaceSlug}/projects/${projectId}/sla-badges/`, {
          params: { work_item_ids: workItemIds.join(",") },
        })
      )) ?? {}
    );
  }

  /** Open timers by status, and met / breached / breach rate by policy, customer and month. Workspace admins. */
  async getReport(workspaceSlug: string, query: TSlaReportQuery = {}): Promise<TSlaReport> {
    return this.call(this.get(`/api/workspaces/${workspaceSlug}/sla/report/`, this.withParams(queryParams(query))));
  }

  /** The URL of the CSV export (a session route: open it in the browser to download). */
  exportUrl(workspaceSlug: string, query: TSlaReportQuery = {}): string {
    const params = new URLSearchParams(
      Object.entries(queryParams(query)).map(([key, value]) => [key, String(value)] as [string, string])
    ).toString();
    return `${this.baseURL}/api/workspaces/${workspaceSlug}/sla/report/export/${params ? `?${params}` : ""}`;
  }
}
