/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { describe, expect, it, vi } from "vitest";
import { WorkspaceDashboardServiceError } from "@plane/services";
import type { TWorkspaceDashboardLayout, TWorkspaceDashboardLayoutItem } from "@plane/types";
import {
  fakeDashboardService,
  makeData,
  makeDefinition,
  makeLayout,
} from "@/components/workspace-dashboard/test-utils";
import { WorkspaceDashboardStore, cleanParams } from "./workspace-dashboard.store";

const item = (id: string, overrides: Partial<TWorkspaceDashboardLayoutItem> = {}): TWorkspaceDashboardLayoutItem => ({
  id,
  widget: "throughput",
  size: "M",
  params: {},
  ...overrides,
});

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

async function loaded(widgets = [item("a"), item("b", { widget: "cycle_time" }), item("c", { widget: "work_aging" })]) {
  const service = fakeDashboardService({ getLayout: vi.fn().mockResolvedValue(makeLayout(widgets)) });
  const store = new WorkspaceDashboardStore({ service });
  await store.fetchWidgets("acme");
  await store.fetchLayout("acme");
  return { store, service };
}

const ids = (store: WorkspaceDashboardStore) => store.layoutMap.acme.widgets.map((w) => w.id);

describe("WorkspaceDashboardStore", () => {
  it("loads the catalogue and the layout", async () => {
    const { store, service } = await loaded();
    expect(service.listWidgets).toHaveBeenCalledWith("acme");
    expect(store.getWidgetDefinition("acme", "throughput")?.title).toBe("Throughput");
    expect(store.getWidgetDefinition("acme", "nope" as never)).toBeUndefined();
    expect(ids(store)).toEqual(["a", "b", "c"]);
  });

  it("loads a widget's data, then keeps an error in its state rather than throwing", async () => {
    const { store, service } = await loaded();
    const pending = deferred<ReturnType<typeof makeData>>();
    service.getWidgetData.mockReturnValueOnce(pending.promise);
    const loading = store.fetchWidgetData("acme", item("a", { params: { range: "4w" } }));
    expect(store.getWidgetState("acme", "a")?.status).toBe("loading");
    pending.resolve(makeData());
    await loading;
    expect(service.getWidgetData).toHaveBeenCalledWith("acme", "throughput", { range: "4w" }, false);
    expect(store.getWidgetState("acme", "a")).toMatchObject({ status: "ready", data: { widget: "throughput" } });

    service.getWidgetData.mockRejectedValueOnce(new WorkspaceDashboardServiceError(500, { error: "boom" }));
    await store.fetchWidgetData("acme", item("a"), true);
    expect(service.getWidgetData).toHaveBeenLastCalledWith("acme", "throughput", {}, true);
    expect(store.getWidgetState("acme", "a")?.status).toBe("error");
    expect(store.getWidgetState("acme", "a")?.error?.message).toBe("boom");
  });

  it("drops an older data answer that arrives after a newer one", async () => {
    const { store, service } = await loaded();
    const slow = deferred<ReturnType<typeof makeData>>();
    service.getWidgetData.mockReturnValueOnce(slow.promise).mockResolvedValueOnce(makeData({ categories: ["new"] }));
    const first = store.fetchWidgetData("acme", item("a"));
    await store.fetchWidgetData("acme", item("a", { params: { range: "4w" } }));
    slow.resolve(makeData({ categories: ["old"] }));
    await first;
    expect(store.getWidgetState("acme", "a")?.data?.categories).toEqual(["new"]);
  });

  it("adds a widget at its default size and saves the layout", async () => {
    const { store, service } = await loaded();
    const added = await store.addWidget("acme", "customer_health");
    expect(added).toMatchObject({ widget: "customer_health", size: "L", params: {} });
    expect(added.id).toMatch(/^[\w-]+$/);
    expect(service.saveLayout).toHaveBeenLastCalledWith("acme", expect.arrayContaining([added]));
    expect(ids(store)).toEqual(["a", "b", "c", added.id]);
    expect(store.layoutMap.acme.is_default).toBe(false);
  });

  it("moves, resizes, removes and sets parameters", async () => {
    const { store, service } = await loaded();
    await store.moveWidget("acme", "c", -1);
    expect(ids(store)).toEqual(["a", "c", "b"]);
    await store.moveWidget("acme", "a", -1); // already first: nothing to save
    expect(service.saveLayout).toHaveBeenCalledTimes(1);
    await store.moveWidget("acme", "a", 1);
    expect(ids(store)).toEqual(["c", "a", "b"]);
    await store.resizeWidget("acme", "b", "L");
    expect(store.layoutMap.acme.widgets[2].size).toBe("L");
    await store.updateWidgetParams("acme", "b", { range: "26w", project_ids: [], group_by: "" });
    expect(store.layoutMap.acme.widgets[2].params).toEqual({ range: "26w" });
    await store.removeWidget("acme", "a");
    expect(ids(store)).toEqual(["c", "b"]);
    expect(service.saveLayout).toHaveBeenCalledTimes(5);
  });

  it("puts the layout back when a save is refused, and throws", async () => {
    const { store, service } = await loaded();
    service.saveLayout.mockRejectedValueOnce(
      new WorkspaceDashboardServiceError(400, { error: "The layout is not valid." })
    );
    await expect(store.removeWidget("acme", "a")).rejects.toThrow("The layout is not valid.");
    expect(ids(store)).toEqual(["a", "b", "c"]);
  });

  it("shows a change at once, before the save answers", async () => {
    const { store, service } = await loaded();
    const pending = deferred<TWorkspaceDashboardLayout>();
    service.saveLayout.mockReturnValueOnce(pending.promise);
    const saving = store.removeWidget("acme", "b");
    expect(ids(store)).toEqual(["a", "c"]);
    pending.resolve(makeLayout([item("a"), item("c")]));
    await saving;
    expect(ids(store)).toEqual(["a", "c"]);
  });

  it("resets to the default layout", async () => {
    const { store, service } = await loaded();
    service.resetLayout.mockResolvedValueOnce(makeLayout([item("default")], true));
    const layout = await store.resetLayout("acme");
    expect(layout.is_default).toBe(true);
    expect(ids(store)).toEqual(["default"]);
  });

  it("cleans empty parameters", () => {
    expect(cleanParams({ range: "4w", project_ids: [], group_by: "", limit: undefined })).toEqual({ range: "4w" });
    expect(cleanParams({ project_ids: ["p"], limit: 3 })).toEqual({ project_ids: ["p"], limit: 3 });
  });

  it("uses the definitions catalogue to pick sizes", () => {
    expect(makeDefinition("coding_activity").default_size).toBe("L");
  });
});
