/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { describe, expect, it, vi } from "vitest";
import { CodingJobServiceError } from "../coding/coding-job.service";
import { UsagePriceService, UsageService } from "./usage.service";

type TSpied = {
  get: () => Promise<unknown>;
  post: () => Promise<unknown>;
  patch: () => Promise<unknown>;
  delete: () => Promise<unknown>;
};

function spy<T>(service: T) {
  const spied = service as unknown as TSpied;
  return {
    get: vi.spyOn(spied, "get"),
    post: vi.spyOn(spied, "post"),
    patch: vi.spyOn(spied, "patch"),
    remove: vi.spyOn(spied, "delete"),
  };
}

describe("UsageService", () => {
  it("reads the workspace's usage routes with only the parameters that are set", async () => {
    const usage = new UsageService("http://api");
    const { get } = spy(usage);
    get.mockResolvedValue({ data: { totals: { tokens: 1 } } });

    await usage.summary("acme", { group_by: "member", from: "2026-10", to: undefined, kind: undefined });
    expect(get).toHaveBeenLastCalledWith("/api/workspaces/acme/usage/summary/", {
      params: { group_by: "member", from: "2026-10" },
    });
    await usage.mine("acme");
    expect(get).toHaveBeenLastCalledWith("/api/workspaces/acme/usage/me/", undefined);
    await usage.records("acme", { cursor: "50:1:0" });
    expect(get).toHaveBeenLastCalledWith("/api/workspaces/acme/usage/records/", { params: { cursor: "50:1:0" } });
    await usage.jobUsage("acme", "p1", "w1", "j1");
    expect(get).toHaveBeenLastCalledWith(
      "/api/workspaces/acme/projects/p1/work-items/w1/coding-jobs/j1/usage/",
      undefined
    );
  });

  it("sets and removes caps", async () => {
    const usage = new UsageService("http://api");
    const { get, post, remove } = spy(usage);
    get.mockResolvedValue({ data: null });
    post.mockResolvedValue({ data: { id: "c1" } });
    remove.mockResolvedValue({ status: 204 });

    expect(await usage.listCaps("acme")).toEqual([]);
    const cap = { scope: "member" as const, member: null, max_tokens: 1000, max_cost_usd: null, max_coding_jobs: 5 };
    expect(await usage.setCap("acme", cap)).toEqual({ id: "c1" });
    expect(post).toHaveBeenCalledWith("/api/workspaces/acme/usage/caps/", cap);
    expect(await usage.removeCap("acme", "c1")).toBeUndefined();
    expect(remove).toHaveBeenCalledWith("/api/workspaces/acme/usage/caps/c1/");
  });

  it("throws the API's refusal with its status and code", async () => {
    const usage = new UsageService("http://api");
    const { get } = spy(usage);
    get.mockRejectedValue({ response: { status: 403, data: { error: "Only workspace admins." } } });
    const error = await usage.summary("acme").catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(CodingJobServiceError);
    expect((error as CodingJobServiceError).status).toBe(403);
    expect((error as CodingJobServiceError).message).toBe("Only workspace admins.");
  });
});

describe("UsagePriceService", () => {
  it("uses God mode's price routes", async () => {
    const prices = new UsagePriceService("http://api");
    const { get, post, patch, remove } = spy(prices);
    get.mockResolvedValue({ data: { results: [], models_seen: [] } });
    post.mockResolvedValue({ data: { id: "p1" } });
    patch.mockResolvedValue({ data: { id: "p1" } });
    remove.mockResolvedValue({ status: 204 });

    expect(await prices.list()).toEqual({ results: [], models_seen: [] });
    expect(get).toHaveBeenCalledWith("/api/instances/usage-prices/");
    const price = { model: "gpt-test", input_per_million: 1, cached_input_per_million: null, output_per_million: 2 };
    await prices.create(price);
    expect(post).toHaveBeenCalledWith("/api/instances/usage-prices/", price);
    await prices.update("p1", { output_per_million: 3 });
    expect(patch).toHaveBeenCalledWith("/api/instances/usage-prices/p1/", { output_per_million: 3 });
    await prices.remove("p1");
    expect(remove).toHaveBeenCalledWith("/api/instances/usage-prices/p1/");
  });

  it("throws a duplicate model as a field error", async () => {
    const prices = new UsagePriceService("http://api");
    const { post } = spy(prices);
    post.mockRejectedValue({
      response: { status: 400, data: { error: "The request is not valid.", errors: { model: ["Taken."] } } },
    });
    const error = (await prices
      .create({ model: "m", input_per_million: 1, cached_input_per_million: null, output_per_million: 1 })
      .catch((caught: unknown) => caught)) as CodingJobServiceError;
    expect(error.fieldErrors).toEqual({ model: ["Taken."] });
  });
});
