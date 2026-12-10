/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { action, makeObservable, observable, runInAction } from "mobx";
import { AutomationRuleService } from "@plane/services";
import type { TAutomationScope } from "@plane/services";
import type {
  TAutomationDryRun,
  TAutomationRule,
  TAutomationRuleWrite,
  TAutomationRun,
  TAutomationRunStatus,
  TAutomationTypes,
} from "@plane/types";

/** The REST calls the store makes. `AutomationRuleService` in the app; a fake in tests. */
export type TAutomationStoreService = Pick<
  AutomationRuleService,
  "getTypes" | "list" | "create" | "update" | "remove" | "test" | "testDraft" | "run" | "listRunsPage" | "getRun"
>;

/** The key a scope's rules are kept under: the project id, or `workspace:<slug>` for the workspace's rules. */
export const scopeKey = ({ workspaceSlug, projectId }: TAutomationScope) => projectId ?? `workspace:${workspaceSlug}`;

export interface IAutomationRuleStore {
  /** Workspace slug → the trigger and action types, once loaded. */
  typesMap: Record<string, TAutomationTypes>;
  /** `scopeKey` → the rules, oldest first, once loaded. */
  rulesMap: Record<string, TAutomationRule[]>;
  /** Rule id → its runs, newest first, once loaded (the pages loaded so far). */
  runsMap: Record<string, TAutomationRun[]>;
  /** Rule id → the cursor of the next (older) page of runs, or null when every run is loaded. */
  runsCursor: Record<string, string | null>;
  getTypes: (workspaceSlug: string) => TAutomationTypes | undefined;
  getRules: (scope: TAutomationScope) => TAutomationRule[] | undefined;
  getRuns: (ruleId: string | null | undefined) => TAutomationRun[] | undefined;
  /** Whether the rule has older runs than those loaded. */
  hasMoreRuns: (ruleId: string) => boolean;
  /** Loads the types once per workspace; later calls reuse them. */
  fetchTypes: (workspaceSlug: string) => Promise<TAutomationTypes>;
  /** Members and admins; a guest's 403 is thrown. */
  fetchRules: (scope: TAutomationScope) => Promise<TAutomationRule[]>;
  /** Admins only. An invalid rule is thrown with each place that is wrong (`fieldErrors`). */
  createRule: (scope: TAutomationScope, data: TAutomationRuleWrite) => Promise<TAutomationRule>;
  updateRule: (
    scope: TAutomationScope,
    ruleId: string,
    data: Partial<TAutomationRuleWrite>
  ) => Promise<TAutomationRule>;
  /** Switches a rule on or off at once, and back if the API refuses. */
  setEnabled: (scope: TAutomationScope, ruleId: string, enabled: boolean) => Promise<TAutomationRule>;
  deleteRule: (scope: TAutomationScope, ruleId: string) => Promise<void>;
  /** Dry run of a saved rule. Changes nothing. */
  testRule: (scope: TAutomationScope, ruleId: string, workItemId: string | null) => Promise<TAutomationDryRun>;
  /** Dry run of the builder's unsaved rule. */
  testDraft: (
    scope: TAutomationScope,
    data: Omit<TAutomationRuleWrite, "name"> & { name?: string },
    workItemId: string | null
  ) => Promise<TAutomationDryRun>;
  /** Runs the rule now; the queued run goes to the top of its history. */
  runRule: (scope: TAutomationScope, ruleId: string, workItemId: string | null) => Promise<TAutomationRun>;
  /** The newest page of runs (again), replacing what was loaded. */
  fetchRuns: (scope: TAutomationScope, ruleId: string, status?: TAutomationRunStatus) => Promise<TAutomationRun[]>;
  /** The next older page of runs, added after those loaded. */
  fetchMoreRuns: (scope: TAutomationScope, ruleId: string) => Promise<TAutomationRun[]>;
  /** One run with the rule as it was when it ran; replaces the listed copy. */
  fetchRun: (scope: TAutomationScope, ruleId: string, runId: string) => Promise<TAutomationRun>;
}

/**
 * Automation rules of a project (or the workspace), their runs, and the types the rule builder offers. Every action
 * throws the API's refusal as an `AutomationServiceError` for the caller to show.
 */
export class AutomationRuleStore implements IAutomationRuleStore {
  typesMap: Record<string, TAutomationTypes> = {};
  rulesMap: Record<string, TAutomationRule[]> = {};
  runsMap: Record<string, TAutomationRun[]> = {};
  runsCursor: Record<string, string | null> = {};

  private service: TAutomationStoreService;
  private typesInFlight: Record<string, Promise<TAutomationTypes>> = {};
  // Bumped by every change, so a list that was requested before it cannot overwrite it.
  private rulesVersion: Record<string, number> = {};
  // The status filter the loaded runs were listed with, for their next page.
  private runsStatus: Record<string, TAutomationRunStatus | undefined> = {};

  constructor(options: { service?: TAutomationStoreService } = {}) {
    makeObservable<AutomationRuleStore, "upsertRule">(this, {
      typesMap: observable,
      rulesMap: observable,
      runsMap: observable,
      runsCursor: observable,
      fetchRules: action,
      createRule: action,
      updateRule: action,
      setEnabled: action,
      deleteRule: action,
      runRule: action,
      fetchRuns: action,
      fetchMoreRuns: action,
      fetchRun: action,
      upsertRule: action,
    });
    this.service = options.service ?? new AutomationRuleService();
  }

  getTypes = (workspaceSlug: string) => this.typesMap[workspaceSlug];

  getRules = (scope: TAutomationScope) => this.rulesMap[scopeKey(scope)];

  getRuns = (ruleId: string | null | undefined) => (ruleId ? this.runsMap[ruleId] : undefined);

  hasMoreRuns = (ruleId: string) => !!this.runsCursor[ruleId];

  fetchTypes = (workspaceSlug: string) => {
    const loaded = this.typesMap[workspaceSlug];
    if (loaded) return Promise.resolve(loaded);
    const inFlight = this.typesInFlight[workspaceSlug];
    if (inFlight) return inFlight;
    const request = this.service
      .getTypes(workspaceSlug)
      .then((types) => {
        runInAction(() => {
          this.typesMap[workspaceSlug] = types;
        });
        return types;
      })
      .finally(() => {
        delete this.typesInFlight[workspaceSlug];
      });
    this.typesInFlight[workspaceSlug] = request;
    return request;
  };

  fetchRules = async (scope: TAutomationScope) => {
    const key = scopeKey(scope);
    const version = this.rulesVersion[key] ?? 0;
    const rules = await this.service.list(scope);
    if ((this.rulesVersion[key] ?? 0) === version) {
      runInAction(() => {
        this.rulesMap[key] = rules;
      });
    }
    return this.rulesMap[key] ?? rules;
  };

  private bump(scope: TAutomationScope) {
    const key = scopeKey(scope);
    this.rulesVersion[key] = (this.rulesVersion[key] ?? 0) + 1;
    return key;
  }

  private upsertRule(scope: TAutomationScope, rule: TAutomationRule) {
    const key = this.bump(scope);
    const rules = this.rulesMap[key] ?? [];
    const index = rules.findIndex((r) => r.id === rule.id);
    this.rulesMap[key] = index === -1 ? [...rules, rule] : rules.map((r, i) => (i === index ? rule : r));
  }

  createRule = async (scope: TAutomationScope, data: TAutomationRuleWrite) => {
    const rule = await this.service.create(scope, data);
    this.upsertRule(scope, rule);
    return rule;
  };

  updateRule = async (scope: TAutomationScope, ruleId: string, data: Partial<TAutomationRuleWrite>) => {
    const rule = await this.service.update(scope, ruleId, data);
    this.upsertRule(scope, rule);
    return rule;
  };

  setEnabled = async (scope: TAutomationScope, ruleId: string, enabled: boolean) => {
    const key = this.bump(scope);
    const before = this.rulesMap[key]?.find((r) => r.id === ruleId);
    if (before) this.upsertRule(scope, { ...before, enabled });
    try {
      const rule = await this.service.update(scope, ruleId, { enabled });
      this.upsertRule(scope, rule);
      return rule;
    } catch (error) {
      if (before) this.upsertRule(scope, before);
      throw error;
    }
  };

  deleteRule = async (scope: TAutomationScope, ruleId: string) => {
    await this.service.remove(scope, ruleId);
    const key = this.bump(scope);
    runInAction(() => {
      this.rulesMap[key] = (this.rulesMap[key] ?? []).filter((r) => r.id !== ruleId);
      delete this.runsMap[ruleId];
      delete this.runsCursor[ruleId];
    });
  };

  testRule = (scope: TAutomationScope, ruleId: string, workItemId: string | null) =>
    this.service.test(scope, ruleId, workItemId);

  testDraft = (
    scope: TAutomationScope,
    data: Omit<TAutomationRuleWrite, "name"> & { name?: string },
    workItemId: string | null
  ) => this.service.testDraft(scope, data, workItemId);

  runRule = async (scope: TAutomationScope, ruleId: string, workItemId: string | null) => {
    const run = await this.service.run(scope, ruleId, workItemId);
    runInAction(() => {
      this.runsMap[ruleId] = [run, ...(this.runsMap[ruleId] ?? []).filter((r) => r.id !== run.id)];
    });
    return run;
  };

  fetchRuns = async (scope: TAutomationScope, ruleId: string, status?: TAutomationRunStatus) => {
    const page = await this.service.listRunsPage(scope, ruleId, status ? { status } : {});
    runInAction(() => {
      this.runsMap[ruleId] = page.results;
      this.runsCursor[ruleId] = page.nextCursor;
      this.runsStatus[ruleId] = status;
    });
    return page.results;
  };

  fetchMoreRuns = async (scope: TAutomationScope, ruleId: string) => {
    const cursor = this.runsCursor[ruleId];
    if (!cursor) return [];
    const status = this.runsStatus[ruleId];
    const page = await this.service.listRunsPage(scope, ruleId, status ? { status, cursor } : { cursor });
    runInAction(() => {
      const loaded = this.runsMap[ruleId] ?? [];
      // Runs made since the first page shift the pages, so a run can come twice.
      const seen = new Set(loaded.map((run) => run.id));
      this.runsMap[ruleId] = [...loaded, ...page.results.filter((run) => !seen.has(run.id))];
      this.runsCursor[ruleId] = page.nextCursor;
    });
    return page.results;
  };

  fetchRun = async (scope: TAutomationScope, ruleId: string, runId: string) => {
    const run = await this.service.getRun(scope, ruleId, runId);
    runInAction(() => {
      const runs = this.runsMap[ruleId] ?? [];
      this.runsMap[ruleId] = runs.some((r) => r.id === runId)
        ? runs.map((r) => (r.id === runId ? run : r))
        : [run, ...runs];
    });
    return run;
  };
}
