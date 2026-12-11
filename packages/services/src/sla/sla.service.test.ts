/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { describe, expect, it, vi } from "vitest";
import { SlaService, SlaServiceError } from "./sla.service";

type TSpied = {
  get: () => Promise<unknown>;
  post: () => Promise<unknown>;
  patch: () => Promise<unknown>;
  delete: () => Promise<unknown>;
};

function service() {
  const sla = new SlaService("http://api");
  const spied = sla as unknown as TSpied;
  return {
    sla,
    get: vi.spyOn(spied, "get"),
    post: vi.spyOn(spied, "post"),
    patch: vi.spyOn(spied, "patch"),
    remove: vi.spyOn(spied, "delete"),
  };
}

describe("SlaService", () => {
  it("manages policies on the session routes", async () => {
    const { sla, get, post, patch, remove } = service();
    get.mockResolvedValue({ data: [{ id: "p1" }] });
    post.mockResolvedValue({ data: { id: "p2" } });
    patch.mockResolvedValue({ data: { id: "p2", enabled: false } });
    remove.mockResolvedValue({ data: undefined });

    expect(await sla.listPolicies("acme")).toEqual([{ id: "p1" }]);
    expect(get).toHaveBeenLastCalledWith("/api/workspaces/acme/sla-policies/");
    await sla.createPolicy("acme", { name: "Gold", first_response_minutes: 60 });
    expect(post).toHaveBeenLastCalledWith("/api/workspaces/acme/sla-policies/", {
      name: "Gold",
      first_response_minutes: 60,
    });
    await sla.updatePolicy("acme", "p2", { enabled: false });
    expect(patch).toHaveBeenLastCalledWith("/api/workspaces/acme/sla-policies/p2/", { enabled: false });
    await sla.deletePolicy("acme", "p2");
    expect(remove).toHaveBeenLastCalledWith("/api/workspaces/acme/sla-policies/p2/");
    post.mockResolvedValue({ data: [{ id: "p2" }, { id: "p1" }] });
    expect(await sla.reorderPolicies("acme", ["p2", "p1"])).toEqual([{ id: "p2" }, { id: "p1" }]);
    expect(post).toHaveBeenLastCalledWith("/api/workspaces/acme/sla-policies/reorder/", { policy_ids: ["p2", "p1"] });
  });

  it("reads timers, a work item's timers, badges and the report", async () => {
    const { sla, get } = service();
    get.mockResolvedValueOnce({ data: { results: [{ id: "t1" }], next_cursor: "50:1:0", next_page_results: true } });
    expect(await sla.listTimers("acme", { status: "breached", customer_id: "c1", perPage: 50 })).toEqual({
      results: [{ id: "t1" }],
      nextCursor: "50:1:0",
    });
    expect(get).toHaveBeenLastCalledWith("/api/workspaces/acme/sla/timers/", {
      params: { status: "breached", customer_id: "c1", per_page: 50 },
    });
    get.mockResolvedValueOnce({ data: { results: [], next_cursor: "50:2:0", next_page_results: false } });
    expect((await sla.listTimers("acme")).nextCursor).toBeNull();
    expect(get).toHaveBeenLastCalledWith("/api/workspaces/acme/sla/timers/", undefined);

    get.mockResolvedValueOnce({ data: { id: "t1", events: [] } });
    await sla.getTimer("acme", "t1");
    expect(get).toHaveBeenLastCalledWith("/api/workspaces/acme/sla/timers/t1/");

    get.mockResolvedValueOnce({ data: [{ id: "t1" }] });
    expect(await sla.getWorkItemTimers("acme", "p1", "w1")).toEqual([{ id: "t1" }]);
    expect(get).toHaveBeenLastCalledWith("/api/workspaces/acme/projects/p1/work-items/w1/sla/");

    get.mockResolvedValueOnce({ data: { w1: { status: "warning" } } });
    expect(await sla.getBadges("acme", "p1", ["w1", "w2"])).toEqual({ w1: { status: "warning" } });
    expect(get).toHaveBeenLastCalledWith("/api/workspaces/acme/projects/p1/sla-badges/", {
      params: { work_item_ids: "w1,w2" },
    });
    get.mockClear();
    expect(await sla.getBadges("acme", "p1", [])).toEqual({});
    expect(get).not.toHaveBeenCalled();

    get.mockResolvedValueOnce({ data: { totals: { total: 0 } } });
    await sla.getReport("acme", { from: "2026-01-01", to: "2026-01-31", policy_id: "" });
    expect(get).toHaveBeenLastCalledWith("/api/workspaces/acme/sla/report/", {
      params: { from: "2026-01-01", to: "2026-01-31" },
    });
  });

  it("builds the CSV export URL", () => {
    const { sla } = service();
    expect(sla.exportUrl("acme")).toBe("http://api/api/workspaces/acme/sla/report/export/");
    expect(sla.exportUrl("acme", { from: "2026-01-01", status: "breached" })).toBe(
      "http://api/api/workspaces/acme/sla/report/export/?from=2026-01-01&status=breached"
    );
  });

  it("throws an invalid policy with its code and each field that is wrong", async () => {
    const { sla, post } = service();
    post.mockRejectedValue({
      response: {
        status: 400,
        data: {
          error: "The SLA policy is not valid.",
          code: "INVALID_SLA_POLICY",
          errors: { business_hours: "Unknown time zone 'Mars'.", name: ["Required."] },
        },
      },
    });
    const error = await sla.createPolicy("acme", {}).catch((e) => e);
    expect(error).toBeInstanceOf(SlaServiceError);
    expect(error.status).toBe(400);
    expect(error.code).toBe("INVALID_SLA_POLICY");
    expect(error.message).toBe("The SLA policy is not valid.");
    expect(error.fieldErrors).toEqual({ business_hours: "Unknown time zone 'Mars'.", name: "Required." });
  });

  it("names a refusal and a network failure", async () => {
    const { sla, get } = service();
    get.mockRejectedValueOnce({ response: { status: 403, data: { error: "Guests cannot see SLAs." } } });
    const refused = await sla.listPolicies("acme").catch((e) => e);
    expect(refused.status).toBe(403);
    expect(refused.message).toBe("Guests cannot see SLAs.");
    get.mockRejectedValueOnce(new Error("offline"));
    const offline = await sla.listPolicies("acme").catch((e) => e);
    expect(offline).toBeInstanceOf(SlaServiceError);
    expect(offline.status).toBe(0);
    expect(offline.fieldErrors).toEqual({});
  });
});
