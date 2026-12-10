/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { describe, expect, it, vi } from "vitest";
import { AutomationServiceError } from "@plane/services";
import type { TAutomationRule } from "@plane/types";
import { makeRule, makeRun } from "@/components/automation-rules/test-utils";
import type { TAutomationStoreService } from "./automation-rule.store";
import { AutomationRuleStore, scopeKey } from "./automation-rule.store";

const fake = (overrides: Partial<TAutomationStoreService> = {}) =>
  ({
    getTypes: vi.fn().mockResolvedValue({ triggers: [], actions: [] }),
    list: vi.fn().mockResolvedValue([]),
    create: vi.fn(),
    update: vi.fn(),
    remove: vi.fn().mockResolvedValue(undefined),
    test: vi.fn(),
    testDraft: vi.fn(),
    run: vi.fn(),
    listRunsPage: vi.fn().mockResolvedValue({ results: [], nextCursor: null }),
    getRun: vi.fn(),
    ...overrides,
  }) as unknown as TAutomationStoreService & Record<string, ReturnType<typeof vi.fn>>;

const PROJECT = { workspaceSlug: "acme", projectId: "p1" };
const WORKSPACE = { workspaceSlug: "acme", projectId: null };

describe("AutomationRuleStore", () => {
  it("keeps a project's rules and the workspace's apart", async () => {
    const service = fake({
      list: vi.fn().mockImplementation(async (scope) => [makeRule(scope.projectId ? "p" : "w")]),
    });
    const store = new AutomationRuleStore({ service });
    await store.fetchRules(PROJECT);
    await store.fetchRules(WORKSPACE);
    expect(store.getRules(PROJECT)?.map((r) => r.id)).toEqual(["p"]);
    expect(store.getRules(WORKSPACE)?.map((r) => r.id)).toEqual(["w"]);
    expect(scopeKey(WORKSPACE)).toBe("workspace:acme");
  });

  it("loads the types once per workspace", async () => {
    const service = fake();
    const store = new AutomationRuleStore({ service });
    await Promise.all([store.fetchTypes("acme"), store.fetchTypes("acme")]);
    await store.fetchTypes("acme");
    expect(service.getTypes).toHaveBeenCalledTimes(1);
    expect(store.getTypes("acme")).toEqual({ triggers: [], actions: [] });
  });

  it("adds a created rule and replaces an updated one", async () => {
    const service = fake({
      create: vi.fn().mockResolvedValue(makeRule("r2")),
      update: vi.fn().mockResolvedValue(makeRule("r1", { name: "Renamed" })),
      list: vi.fn().mockResolvedValue([makeRule("r1")]),
    });
    const store = new AutomationRuleStore({ service });
    await store.fetchRules(PROJECT);
    await store.createRule(PROJECT, { name: "R", trigger_type: "manual", actions: [] });
    await store.updateRule(PROJECT, "r1", { name: "Renamed" });
    expect(store.getRules(PROJECT)?.map((r) => [r.id, r.name])).toEqual([
      ["r1", "Renamed"],
      ["r2", "Rule r2"],
    ]);
  });

  it("does not let a list requested before a change overwrite it", async () => {
    let resolveList: (rules: TAutomationRule[]) => void = () => undefined;
    const service = fake({
      list: vi.fn().mockReturnValue(new Promise((resolve) => (resolveList = resolve))),
      create: vi.fn().mockResolvedValue(makeRule("new")),
    });
    const store = new AutomationRuleStore({ service });
    const listing = store.fetchRules(PROJECT);
    await store.createRule(PROJECT, { name: "R", trigger_type: "manual", actions: [] });
    resolveList([]);
    await listing;
    expect(store.getRules(PROJECT)?.map((r) => r.id)).toEqual(["new"]);
  });

  it("switches a rule at once and back when the API refuses", async () => {
    const service = fake({
      list: vi.fn().mockResolvedValue([makeRule("r1")]),
      update: vi.fn().mockRejectedValue(new AutomationServiceError(403, { error: "No" })),
    });
    const store = new AutomationRuleStore({ service });
    await store.fetchRules(PROJECT);
    const pending = store.setEnabled(PROJECT, "r1", false);
    expect(store.getRules(PROJECT)?.[0].enabled).toBe(false);
    await expect(pending).rejects.toBeInstanceOf(AutomationServiceError);
    expect(store.getRules(PROJECT)?.[0].enabled).toBe(true);
  });

  it("removes a deleted rule and its runs", async () => {
    const service = fake({
      list: vi.fn().mockResolvedValue([makeRule("r1"), makeRule("r2")]),
      listRunsPage: vi.fn().mockResolvedValue({ results: [makeRun("x")], nextCursor: null }),
    });
    const store = new AutomationRuleStore({ service });
    await store.fetchRules(PROJECT);
    await store.fetchRuns(PROJECT, "r1");
    await store.deleteRule(PROJECT, "r1");
    expect(store.getRules(PROJECT)?.map((r) => r.id)).toEqual(["r2"]);
    expect(store.getRuns("r1")).toBeUndefined();
  });

  it("puts a manual run at the top of the history and fills in a run's detail", async () => {
    const service = fake({
      listRunsPage: vi.fn().mockResolvedValue({ results: [makeRun("old")], nextCursor: null }),
      run: vi.fn().mockResolvedValue(makeRun("new", { status: "queued" })),
      getRun: vi.fn().mockResolvedValue(makeRun("new", { status: "failed", error: "boom" })),
    });
    const store = new AutomationRuleStore({ service });
    await store.fetchRuns(PROJECT, "r1", "failed");
    expect(service.listRunsPage).toHaveBeenCalledWith(PROJECT, "r1", { status: "failed" });
    await store.runRule(PROJECT, "r1", "w1");
    expect(store.getRuns("r1")?.map((r) => [r.id, r.status])).toEqual([
      ["new", "queued"],
      ["old", "succeeded"],
    ]);
    await store.fetchRun(PROJECT, "r1", "new");
    expect(store.getRuns("r1")?.[0]).toMatchObject({ id: "new", status: "failed", error: "boom" });
  });

  it("loads older runs page by page, with the same filter, without repeating a run", async () => {
    const listRunsPage = vi
      .fn()
      .mockResolvedValueOnce({ results: [makeRun("a"), makeRun("b")], nextCursor: "2:1:0" })
      .mockResolvedValueOnce({ results: [makeRun("b"), makeRun("c")], nextCursor: null });
    const store = new AutomationRuleStore({ service: fake({ listRunsPage }) });
    await store.fetchRuns(PROJECT, "r1", "failed");
    expect(store.hasMoreRuns("r1")).toBe(true);
    await store.fetchMoreRuns(PROJECT, "r1");
    expect(listRunsPage).toHaveBeenLastCalledWith(PROJECT, "r1", { status: "failed", cursor: "2:1:0" });
    expect(store.getRuns("r1")?.map((r) => r.id)).toEqual(["a", "b", "c"]);
    expect(store.hasMoreRuns("r1")).toBe(false);
    // Nothing more to load: no request.
    expect(await store.fetchMoreRuns(PROJECT, "r1")).toEqual([]);
    expect(listRunsPage).toHaveBeenCalledTimes(2);
  });

  it("keeps the rule as the API returns it after an edit, owner included", async () => {
    const before = makeRule("r1", { owner: "u-ada", owner_name: "Ada" });
    const after = makeRule("r1", { owner: "u-bob", owner_name: "Bob", name: "Edited" });
    const service = fake({ list: vi.fn().mockResolvedValue([before]), update: vi.fn().mockResolvedValue(after) });
    const store = new AutomationRuleStore({ service });
    await store.fetchRules(PROJECT);
    await store.updateRule(PROJECT, "r1", { actions: [] });
    expect(store.getRules(PROJECT)?.[0]).toMatchObject({ owner: "u-bob", owner_name: "Bob", name: "Edited" });
  });

  it("passes dry runs through without keeping anything", async () => {
    const result = {
      would_run: true,
      actions: [],
      condition_results: [],
      conditions_matched: true,
      trigger_matched: null,
    };
    const service = fake({ test: vi.fn().mockResolvedValue(result), testDraft: vi.fn().mockResolvedValue(result) });
    const store = new AutomationRuleStore({ service });
    expect(await store.testRule(PROJECT, "r1", null)).toBe(result);
    expect(await store.testDraft(PROJECT, { trigger_type: "manual", actions: [] }, "w1")).toBe(result);
    expect(service.testDraft).toHaveBeenCalledWith(PROJECT, { trigger_type: "manual", actions: [] }, "w1");
  });
});
