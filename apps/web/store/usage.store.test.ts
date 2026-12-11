/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { describe, expect, it, vi } from "vitest";
import type { TUsageCap } from "@plane/types";
import type { TUsageStoreService } from "./usage.store";
import { UsageStore, summaryKey } from "./usage.store";

const cap = (id: string, overrides: Partial<TUsageCap> = {}): TUsageCap => ({
  id,
  scope: "member",
  member: null,
  member_name: "",
  max_tokens: 100,
  max_cost_usd: null,
  max_coding_jobs: null,
  created_at: "2026-12-01T00:00:00Z",
  updated_at: "2026-12-01T00:00:00Z",
  ...overrides,
});

const fakeService = (overrides: Partial<TUsageStoreService> = {}) =>
  ({
    summary: vi.fn().mockResolvedValue({ totals: { tokens: 5 } }),
    mine: vi.fn().mockResolvedValue({ totals: { tokens: 1 }, caps: [] }),
    listCaps: vi.fn().mockResolvedValue([cap("c1")]),
    setCap: vi.fn(),
    removeCap: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  }) as unknown as TUsageStoreService & Record<string, ReturnType<typeof vi.fn>>;

describe("UsageStore", () => {
  it("keeps each query's summary apart, whatever order its parameters come in", async () => {
    const service = fakeService();
    const store = new UsageStore({ service });
    await store.fetchSummary("acme", { group_by: "member", from: "2026-10" });
    expect(service.summary).toHaveBeenCalledWith("acme", { group_by: "member", from: "2026-10" });
    expect(store.getSummary("acme", { from: "2026-10", group_by: "member" })?.totals.tokens).toBe(5);
    expect(store.getSummary("acme", { group_by: "agent" })).toBeUndefined();
    expect(summaryKey("acme", { to: undefined, from: "2026-01" })).toBe("acme|from=2026-01");
  });

  it("loads the caller's own usage", async () => {
    const store = new UsageStore({ service: fakeService() });
    await store.fetchMine("acme");
    expect(store.mine.acme?.totals.tokens).toBe(1);
  });

  it("replaces a cap that is set again and drops a removed one", async () => {
    const service = fakeService({ setCap: vi.fn().mockResolvedValue(cap("c1", { max_tokens: 500 })) });
    const store = new UsageStore({ service });
    await store.fetchCaps("acme");
    await store.setCap("acme", { scope: "member", max_tokens: 500, max_cost_usd: null, max_coding_jobs: null });
    expect(store.caps.acme).toHaveLength(1);
    expect(store.caps.acme?.[0]?.max_tokens).toBe(500);
    (service.setCap as ReturnType<typeof vi.fn>).mockResolvedValue(cap("c2", { scope: "workspace" }));
    await store.setCap("acme", { scope: "workspace", max_tokens: 1, max_cost_usd: null, max_coding_jobs: null });
    expect(store.caps.acme?.map((c) => c.id)).toEqual(["c1", "c2"]);
    await store.removeCap("acme", "c1");
    expect(store.caps.acme?.map((c) => c.id)).toEqual(["c2"]);
  });

  it("passes the API's refusal on and keeps what it had", async () => {
    const service = fakeService({ removeCap: vi.fn().mockRejectedValue(new Error("403")) });
    const store = new UsageStore({ service });
    await store.fetchCaps("acme");
    await expect(store.removeCap("acme", "c1")).rejects.toThrow("403");
    expect(store.caps.acme).toHaveLength(1);
  });
});
