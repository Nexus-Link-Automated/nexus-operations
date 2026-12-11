/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { describe, expect, it, vi } from "vitest";
import { TimeLogServiceError } from "@plane/services";
import { fakeTimeLogService, makeEntry, makeLog, makeMine, makeReport } from "@/components/time-tracking/test-utils";
import { TimeLogStore } from "./time-log.store";

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

describe("TimeLogStore", () => {
  it("keeps a work item's logs newest day first, with the total", async () => {
    const service = fakeTimeLogService({
      list: vi
        .fn()
        .mockResolvedValue([
          makeLog("old", { logged_on: "2026-12-01", duration: 15 }),
          makeLog("new", { logged_on: "2026-12-09", duration: 45 }),
        ]),
    });
    const store = new TimeLogStore({ service });
    await store.fetchWorkItemLogs("acme", "p1", "w1");
    expect(service.list).toHaveBeenCalledWith("acme", "p1", "w1");
    expect(store.getWorkItemLogs("w1")?.map((log) => log.id)).toEqual(["new", "old"]);
    expect(store.getWorkItemTotal("w1")).toBe(60);
    expect(store.getWorkItemTotal("other")).toBe(0);
    expect(store.getWorkItemLogs(undefined)).toBeUndefined();
  });

  it("adds, edits and removes logs in place", async () => {
    const service = fakeTimeLogService({
      list: vi.fn().mockResolvedValue([makeLog("a", { logged_on: "2026-12-05", duration: 30 })]),
      create: vi.fn().mockResolvedValue(makeLog("b", { logged_on: "2026-12-08", duration: 90 })),
      update: vi.fn().mockResolvedValue(makeLog("a", { logged_on: "2026-12-09", duration: 20 })),
    });
    const store = new TimeLogStore({ service });
    await store.fetchWorkItemLogs("acme", "p1", "w1");

    await store.createLog("acme", "p1", "w1", { duration: 90, logged_on: "2026-12-08" });
    expect(service.create).toHaveBeenCalledWith("acme", "p1", "w1", { duration: 90, logged_on: "2026-12-08" });
    expect(store.getWorkItemLogs("w1")?.map((log) => log.id)).toEqual(["b", "a"]);
    expect(store.getWorkItemTotal("w1")).toBe(120);

    await store.updateLog("acme", "p1", "w1", "a", { duration: 20, logged_on: "2026-12-09" });
    expect(store.getWorkItemLogs("w1")?.map((log) => [log.id, log.duration])).toEqual([
      ["a", 20],
      ["b", 90],
    ]);

    await store.removeLog("acme", "p1", "w1", "b");
    expect(service.remove).toHaveBeenCalledWith("acme", "p1", "w1", "b");
    expect(store.getWorkItemLogs("w1")?.map((log) => log.id)).toEqual(["a"]);
  });

  it("leaves the logs as they were when a write is refused", async () => {
    const service = fakeTimeLogService({
      list: vi.fn().mockResolvedValue([makeLog("a")]),
      create: vi.fn().mockRejectedValue(new TimeLogServiceError(403, { detail: "no" })),
      remove: vi.fn().mockRejectedValue(new TimeLogServiceError(403, { error: "no" })),
    });
    const store = new TimeLogStore({ service });
    await store.fetchWorkItemLogs("acme", "p1", "w1");
    await expect(store.createLog("acme", "p1", "w1", { duration: 5 })).rejects.toBeInstanceOf(TimeLogServiceError);
    await expect(store.removeLog("acme", "p1", "w1", "a")).rejects.toBeInstanceOf(TimeLogServiceError);
    expect(store.getWorkItemLogs("w1")?.map((log) => log.id)).toEqual(["a"]);
  });

  it("keeps only the newest answer for my time", async () => {
    const first = deferred<ReturnType<typeof makeMine>>();
    const second = deferred<ReturnType<typeof makeMine>>();
    const service = fakeTimeLogService({
      mine: vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise),
    });
    const store = new TimeLogStore({ service });
    const older = store.fetchMyLogs("acme", { date_from: "2026-11-01", date_to: "2026-11-30" });
    const newer = store.fetchMyLogs("acme", { date_from: "2026-12-01", date_to: "2026-12-31" });
    second.resolve(makeMine({ date_from: "2026-12-01", total_duration: 60, results: [makeEntry("e1")] }));
    first.resolve(makeMine({ date_from: "2026-11-01", total_duration: 999 }));
    expect(await newer).toMatchObject({ total_duration: 60 });
    expect(await older).toBeUndefined();
    expect(store.myLogsMap.acme.total_duration).toBe(60);
    expect(service.mine).toHaveBeenLastCalledWith("acme", { date_from: "2026-12-01", date_to: "2026-12-31" });
  });

  it("loads a report without entries, and the entries only for an export", async () => {
    const service = fakeTimeLogService({
      report: vi
        .fn()
        .mockResolvedValueOnce(makeReport({ total_duration: 30 }))
        .mockResolvedValueOnce(makeReport({ entries: [makeEntry("e1")], truncated: true, entry_count: 9 })),
    });
    const store = new TimeLogStore({ service });
    await store.fetchReport("acme", "p1", { date_from: "2026-12-07", date_to: "2026-12-13" });
    expect(service.report).toHaveBeenLastCalledWith("acme", "p1", {
      date_from: "2026-12-07",
      date_to: "2026-12-13",
      include_entries: false,
    });
    expect(store.reportMap.p1.total_duration).toBe(30);

    const exported = await store.fetchReportEntries("acme", "p1", { date_from: "2026-12-07", date_to: "2026-12-13" });
    expect(service.report).toHaveBeenLastCalledWith("acme", "p1", {
      date_from: "2026-12-07",
      date_to: "2026-12-13",
      include_entries: true,
    });
    expect(exported.entries.map((row) => row.id)).toEqual(["e1"]);
    expect(exported.truncated).toBe(true);
    // The export leaves the report on screen alone.
    expect(store.reportMap.p1.total_duration).toBe(30);
  });

  it("drops an older report answer for the same project", async () => {
    const first = deferred<ReturnType<typeof makeReport>>();
    const service = fakeTimeLogService({
      report: vi
        .fn()
        .mockReturnValueOnce(first.promise)
        .mockResolvedValueOnce(makeReport({ total_duration: 5 })),
    });
    const store = new TimeLogStore({ service });
    const older = store.fetchReport("acme", "p1", {});
    await store.fetchReport("acme", "p1", {});
    first.resolve(makeReport({ total_duration: 100 }));
    expect(await older).toBeUndefined();
    expect(store.reportMap.p1.total_duration).toBe(5);
  });
});
