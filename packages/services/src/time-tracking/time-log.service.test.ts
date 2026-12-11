/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { describe, expect, it, vi } from "vitest";
import { TimeLogService, TimeLogServiceError } from "./time-log.service";

type TSpied = {
  get: () => Promise<unknown>;
  post: () => Promise<unknown>;
  patch: () => Promise<unknown>;
  delete: () => Promise<unknown>;
};

function service() {
  const logs = new TimeLogService("http://api");
  const spied = logs as unknown as TSpied;
  return {
    logs,
    get: vi.spyOn(spied, "get"),
    post: vi.spyOn(spied, "post"),
    patch: vi.spyOn(spied, "patch"),
    del: vi.spyOn(spied, "delete"),
  };
}

const LOGS = "/api/workspaces/acme/projects/p1/work-items/w1/worklogs/";

describe("TimeLogService", () => {
  it("reads and writes a work item's logs on the session routes", async () => {
    const { logs, get, post, patch, del } = service();
    get.mockResolvedValue({ data: [{ id: "l1" }] });
    post.mockResolvedValue({ data: { id: "l2" } });
    patch.mockResolvedValue({ data: { id: "l2", duration: 30 } });
    del.mockResolvedValue({ data: undefined });

    expect(await logs.list("acme", "p1", "w1")).toEqual([{ id: "l1" }]);
    expect(get).toHaveBeenCalledWith(LOGS);
    await logs.create("acme", "p1", "w1", { duration: 90, logged_on: "2026-12-01", description: "pairing" });
    expect(post).toHaveBeenCalledWith(LOGS, { duration: 90, logged_on: "2026-12-01", description: "pairing" });
    expect(await logs.update("acme", "p1", "w1", "l2", { duration: 30 })).toEqual({ id: "l2", duration: 30 });
    expect(patch).toHaveBeenCalledWith(`${LOGS}l2/`, { duration: 30 });
    await logs.remove("acme", "p1", "w1", "l2");
    expect(del).toHaveBeenCalledWith(`${LOGS}l2/`);
  });

  it("an empty answer is an empty list", async () => {
    const { logs, get } = service();
    get.mockResolvedValue({ data: undefined });
    expect(await logs.list("acme", "p1", "w1")).toEqual([]);
  });

  it("sends the range and report options only when given", async () => {
    const { logs, get } = service();
    get.mockResolvedValue({ data: { total_duration: 0 } });

    await logs.mine("acme");
    expect(get).toHaveBeenLastCalledWith("/api/workspaces/acme/my-worklogs/", { params: {} });
    await logs.mine("acme", { date_from: "2026-12-01", date_to: "2026-12-07" });
    expect(get).toHaveBeenLastCalledWith("/api/workspaces/acme/my-worklogs/", {
      params: { date_from: "2026-12-01", date_to: "2026-12-07" },
    });
    await logs.report("acme", "p1", { date_from: "2026-12-01", member_id: "u1", include_entries: true });
    expect(get).toHaveBeenLastCalledWith("/api/workspaces/acme/projects/p1/worklog-report/", {
      params: { date_from: "2026-12-01", member_id: "u1", include_entries: "true" },
    });
    await logs.report("acme", "p1", { include_entries: false });
    expect(get).toHaveBeenLastCalledWith("/api/workspaces/acme/projects/p1/worklog-report/", { params: {} });
  });

  it("turns a refusal into a TimeLogServiceError with the API's words and field errors", async () => {
    const { logs, post, get } = service();
    post.mockRejectedValue({ response: { status: 400, data: { duration: ["Ensure this value is >= 1."] } } });
    const error = await logs.create("acme", "p1", "w1", { duration: 0 }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(TimeLogServiceError);
    expect((error as TimeLogServiceError).status).toBe(400);
    expect((error as TimeLogServiceError).fieldErrors).toEqual({ duration: ["Ensure this value is >= 1."] });

    get.mockRejectedValue({ response: { status: 400, data: { error: "date_from must not be after date_to." } } });
    const refused = await logs.mine("acme", { date_from: "b", date_to: "a" }).catch((caught: unknown) => caught);
    expect((refused as TimeLogServiceError).message).toBe("date_from must not be after date_to.");
    expect((refused as TimeLogServiceError).fieldErrors).toEqual({});

    get.mockRejectedValue(new Error("offline"));
    const offline = await logs.list("acme", "p1", "w1").catch((caught: unknown) => caught);
    expect((offline as TimeLogServiceError).status).toBe(0);
    expect((offline as TimeLogServiceError).message).toContain("network error");
  });
});
