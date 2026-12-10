/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { API_BASE_URL } from "@plane/constants";
import type {
  TAutomationDryRun,
  TAutomationErrorCode,
  TAutomationRule,
  TAutomationRuleWrite,
  TAutomationRun,
  TAutomationRunStatus,
  TAutomationTypes,
} from "@plane/types";
import { APIService } from "../api.service";

/** A refused or failed automation request. `code` is the API's refusal code when it sent one. */
export class AutomationServiceError extends Error {
  readonly status: number;
  readonly code: TAutomationErrorCode | string | null;
  readonly data: unknown;

  constructor(status: number, data: unknown) {
    const body = (data as { error?: unknown; detail?: unknown; code?: unknown } | undefined) ?? {};
    const message = typeof body.error === "string" ? body.error : typeof body.detail === "string" ? body.detail : "";
    super(message || `Automation request failed (${status || "network error"})`);
    this.name = "AutomationServiceError";
    this.status = status;
    this.code = typeof body.code === "string" ? body.code : null;
    this.data = data;
  }

  /**
   * What is wrong, by place: `{"actions[0].config.state_id": "Not a state of this project."}` for an invalid rule,
   * `{"name": ["This field is required."]}` for a malformed request. Each value as one string.
   */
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

export function toAutomationError(error: unknown): AutomationServiceError {
  const response = (error as { response?: { status?: number; data?: unknown } } | undefined)?.response;
  return new AutomationServiceError(response?.status ?? 0, response?.data);
}

type TPaginated<T> = { results: T[]; next_cursor?: string; next_page_results?: boolean };

/** A page of runs and the cursor of the next (older) page, or null on the last page. */
export type TAutomationRunPage = { results: TAutomationRun[]; nextCursor: string | null };

/** Where a rule lives: a project's rules, or the workspace's when `projectId` is null. */
export type TAutomationScope = { workspaceSlug: string; projectId: string | null };

/**
 * Automation rules and their runs, through the web app's session routes (the same paths as `/api/v1/`). Every
 * failure is thrown as an `AutomationServiceError`.
 */
export class AutomationRuleService extends APIService {
  constructor(BASE_URL?: string) {
    super(BASE_URL || API_BASE_URL);
  }

  private rulesPath({ workspaceSlug, projectId }: TAutomationScope) {
    const project = projectId ? `projects/${projectId}/` : "";
    return `/api/workspaces/${workspaceSlug}/${project}automations/`;
  }

  private async call<T>(request: Promise<{ data?: unknown } | undefined>): Promise<T> {
    try {
      const response = await request;
      return response?.data as T;
    } catch (error) {
      throw toAutomationError(error);
    }
  }

  /** The trigger and action types with their config schemas, the condition fields and the template variables. */
  async getTypes(workspaceSlug: string): Promise<TAutomationTypes> {
    return this.call(this.get(`/api/workspaces/${workspaceSlug}/automation-types/`));
  }

  /** The rules, oldest first (up to 100). */
  async list(scope: TAutomationScope): Promise<TAutomationRule[]> {
    const page = await this.call<TPaginated<TAutomationRule>>(this.get(this.rulesPath(scope)));
    return page?.results ?? [];
  }

  async create(scope: TAutomationScope, data: TAutomationRuleWrite): Promise<TAutomationRule> {
    return this.call(this.post(this.rulesPath(scope), data));
  }

  async update(scope: TAutomationScope, ruleId: string, data: Partial<TAutomationRuleWrite>): Promise<TAutomationRule> {
    return this.call(this.patch(`${this.rulesPath(scope)}${ruleId}/`, data));
  }

  async remove(scope: TAutomationScope, ruleId: string): Promise<void> {
    await this.call(this.delete(`${this.rulesPath(scope)}${ruleId}/`));
  }

  /** Dry run of a saved rule on a work item (or none). Changes nothing. */
  async test(scope: TAutomationScope, ruleId: string, workItemId: string | null): Promise<TAutomationDryRun> {
    return this.call(
      this.post(`${this.rulesPath(scope)}${ruleId}/test/`, workItemId ? { work_item_id: workItemId } : {})
    );
  }

  /** Dry run of a rule that is not saved yet (what the builder shows). */
  async testDraft(
    scope: TAutomationScope,
    data: Omit<TAutomationRuleWrite, "name"> & { name?: string },
    workItemId: string | null
  ): Promise<TAutomationDryRun> {
    return this.call(
      this.post(`${this.rulesPath(scope)}test/`, { ...data, ...(workItemId ? { work_item_id: workItemId } : {}) })
    );
  }

  /** Runs the rule now; resolves with the queued run. */
  async run(scope: TAutomationScope, ruleId: string, workItemId: string | null): Promise<TAutomationRun> {
    return this.call(
      this.post(`${this.rulesPath(scope)}${ruleId}/run/`, workItemId ? { work_item_id: workItemId } : {})
    );
  }

  /** The rule's runs, newest first (the newest 50), optionally only those with `status`. */
  async listRuns(scope: TAutomationScope, ruleId: string, status?: TAutomationRunStatus): Promise<TAutomationRun[]> {
    return (await this.listRunsPage(scope, ruleId, { status })).results;
  }

  /**
   * One page of the rule's runs, newest first. `nextCursor` is set while older runs remain: pass it back as
   * `cursor` for the next page.
   */
  async listRunsPage(
    scope: TAutomationScope,
    ruleId: string,
    { status, cursor, perPage }: { status?: TAutomationRunStatus; cursor?: string | null; perPage?: number } = {}
  ): Promise<TAutomationRunPage> {
    const params: Record<string, string | number> = {};
    if (status) params.status = status;
    if (cursor) params.cursor = cursor;
    if (perPage) params.per_page = perPage;
    const page = await this.call<TPaginated<TAutomationRun>>(
      this.get(`${this.rulesPath(scope)}${ruleId}/runs/`, Object.keys(params).length ? { params } : undefined)
    );
    return {
      results: page?.results ?? [],
      nextCursor: page?.next_page_results && page.next_cursor ? page.next_cursor : null,
    };
  }

  /** One run with the rule as it was when it ran. */
  async getRun(scope: TAutomationScope, ruleId: string, runId: string): Promise<TAutomationRun> {
    return this.call(this.get(`${this.rulesPath(scope)}${ruleId}/runs/${runId}/`));
  }
}
