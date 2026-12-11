/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { describe, expect, it, vi } from "vitest";
import { WorkspaceSearchServiceError } from "@plane/services";
import { fakeSearchService, makePage, makeResult } from "@/components/workspace-search/test-utils";
import { WorkspaceSearchStore } from "./workspace-search.store";

/** A promise the test settles itself. */
function deferred<T>() {
  const handle: { resolve: (value: T) => void } = { resolve: () => undefined };
  const promise = new Promise<T>((settle) => {
    handle.resolve = settle;
  });
  return { promise, handle };
}

describe("WorkspaceSearchStore", () => {
  it("searches with the filters and keeps the first page, counts and mode", async () => {
    const service = fakeSearchService({
      search: vi
        .fn()
        .mockResolvedValue(makePage([makeResult("1")], { has_more: true, next_cursor: "20", mode: "hybrid" })),
    });
    const store = new WorkspaceSearchStore({ service });

    await store.runSearch("acme", "  login ", { type: ["work_item"] });

    expect(service.search).toHaveBeenCalledWith("acme", { q: "login", type: ["work_item"], limit: 20, counts: true });
    expect(store.search?.results.map((r) => r.id)).toEqual(["1"]);
    expect(store.search?.counts?.work_item).toBe(1);
    expect(store.search?.mode).toBe("hybrid");
    expect(store.search?.hasMore).toBe(true);
    expect(store.search?.loading).toBe(false);
  });

  it("does not search for less than two characters", async () => {
    const service = fakeSearchService();
    const store = new WorkspaceSearchStore({ service });
    await store.runSearch("acme", "x");
    expect(service.search).not.toHaveBeenCalled();
    expect(store.search).toBeNull();
  });

  it("loads more after the cursor without repeating results", async () => {
    const service = fakeSearchService({
      search: vi
        .fn()
        .mockResolvedValueOnce(makePage([makeResult("1"), makeResult("2")], { has_more: true, next_cursor: "2" }))
        .mockResolvedValueOnce(makePage([makeResult("2"), makeResult("3")], { has_more: false, next_cursor: null })),
    });
    const store = new WorkspaceSearchStore({ service });
    await store.runSearch("acme", "login", { project: "p1" });
    await store.loadMore();

    expect(service.search).toHaveBeenLastCalledWith("acme", { q: "login", project: "p1", cursor: "2", limit: 20 });
    expect(store.search?.results.map((r) => r.id)).toEqual(["1", "2", "3"]);
    expect(store.search?.hasMore).toBe(false);
    await store.loadMore(); // nothing more to load
    expect(service.search).toHaveBeenCalledTimes(2);
  });

  it("drops an answer that arrives after a newer search", async () => {
    const first = deferred<unknown>();
    const service = fakeSearchService({
      search: vi
        .fn()
        .mockImplementationOnce(() => first.promise)
        .mockResolvedValueOnce(makePage([makeResult("new")])),
    });
    const store = new WorkspaceSearchStore({ service });
    const older = store.runSearch("acme", "old query");
    await store.runSearch("acme", "new query");
    first.handle.resolve(makePage([makeResult("old")]));
    await older;
    expect(store.search?.query).toBe("new query");
    expect(store.search?.results.map((r) => r.id)).toEqual(["new"]);
  });

  it("names a rate limit and other failures", async () => {
    const service = fakeSearchService({
      search: vi
        .fn()
        .mockRejectedValueOnce(new WorkspaceSearchServiceError(429, { error: "slow down", code: "RATE_LIMITED" }))
        .mockRejectedValueOnce(new Error("offline")),
    });
    const store = new WorkspaceSearchStore({ service });
    await store.runSearch("acme", "login");
    expect(store.search?.error).toBe("rate_limited");
    await store.runSearch("acme", "login");
    expect(store.search?.error).toBe("failed");
  });

  it("asks, keeping only the latest answer, and names why asking failed", async () => {
    const answer = { answer: "Yes [1].", answered: true, citations: [], sources: [] };
    const service = fakeSearchService({
      ask: vi
        .fn()
        .mockResolvedValueOnce(answer)
        .mockRejectedValueOnce(new WorkspaceSearchServiceError(409, { error: "x", code: "ASK_NOT_CONFIGURED" }))
        .mockRejectedValueOnce(new WorkspaceSearchServiceError(502, { error: "x", code: "ASK_PROVIDER_ERROR" })),
    });
    const store = new WorkspaceSearchStore({ service });

    await store.askQuestion("acme", " is it fixed? ", { type: ["page"], since: "2026-01-01" });
    expect(service.ask).toHaveBeenCalledWith("acme", "is it fixed?", { type: ["page"], project: undefined });
    expect(store.ask?.answer).toEqual(answer);

    await store.askQuestion("acme", "again?");
    expect(store.ask?.answer).toBeNull();
    expect(store.ask?.error).toBe("not_configured");
    await store.askQuestion("acme", "again?");
    expect(store.ask?.error).toBe("provider");

    await store.askQuestion("acme", "no");
    expect(service.ask).toHaveBeenCalledTimes(3);
    store.clearAsk();
    expect(store.ask).toBeNull();
  });

  it("reads what search can do per workspace", async () => {
    const service = fakeSearchService();
    const store = new WorkspaceSearchStore({ service });
    await store.fetchStatus("acme");
    expect(store.statusMap.acme.ask_enabled).toBe(true);
    service.status.mockRejectedValueOnce(new Error("offline"));
    expect(await store.fetchStatus("other")).toBeUndefined();
  });
});
