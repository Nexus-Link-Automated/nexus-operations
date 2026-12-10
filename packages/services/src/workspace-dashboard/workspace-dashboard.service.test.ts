/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { describe, expect, it, vi } from "vitest";
import {
  WorkspaceDashboardService,
  WorkspaceDashboardServiceError,
  dashboardQuery,
} from "./workspace-dashboard.service";

type TSpied = {
  get: () => Promise<unknown>;
  put: () => Promise<unknown>;
  delete: () => Promise<unknown>;
};

function service() {
  const dashboard = new WorkspaceDashboardService("http://api");
  const spied = dashboard as unknown as TSpied;
  return {
    dashboard,
    get: vi.spyOn(spied, "get"),
    put: vi.spyOn(spied, "put"),
    remove: vi.spyOn(spied, "delete"),
  };
}

describe("WorkspaceDashboardService", () => {
  it("uses the workspace's session routes", async () => {
    const { dashboard, get, put, remove } = service();
    get.mockResolvedValue({ data: { results: [{ key: "throughput" }] } });
    expect(await dashboard.listWidgets("acme")).toEqual([{ key: "throughput" }]);
    expect(get).toHaveBeenLastCalledWith("/api/workspaces/acme/dashboard/widgets/");

    get.mockResolvedValue({ data: { widget: "throughput", series: [] } });
    await dashboard.getWidgetData("acme", "throughput", { range: "4w", project_ids: ["p1", "p2"] }, true);
    expect(get).toHaveBeenLastCalledWith("/api/workspaces/acme/dashboard/widgets/throughput/", {
      params: { range: "4w", project_ids: "p1,p2", refresh: "true" },
    });

    get.mockResolvedValue({ data: { widgets: [], is_default: true, updated_at: null } });
    expect((await dashboard.getLayout("acme")).is_default).toBe(true);
    expect(get).toHaveBeenLastCalledWith("/api/workspaces/acme/dashboard/layout/");

    const widgets = [{ id: "a", widget: "throughput" as const, size: "M" as const, params: {} }];
    put.mockResolvedValue({ data: { widgets, is_default: false, updated_at: "2026-12-10T00:00:00Z" } });
    expect((await dashboard.saveLayout("acme", widgets)).widgets).toEqual(widgets);
    expect(put).toHaveBeenCalledWith("/api/workspaces/acme/dashboard/layout/", { widgets });

    remove.mockResolvedValue({ data: { widgets: [], is_default: true, updated_at: null } });
    expect((await dashboard.resetLayout("acme")).is_default).toBe(true);
    expect(remove).toHaveBeenCalledWith("/api/workspaces/acme/dashboard/layout/");
  });

  it("throws the API's refusal with its status, code and field errors", async () => {
    const { dashboard, get, put } = service();
    get.mockRejectedValue({
      response: { status: 400, data: { error: "Not valid.", code: "INVALID_PARAMS", errors: { range: ["Bad."] } } },
    });
    const error = await dashboard.getWidgetData("acme", "throughput").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(WorkspaceDashboardServiceError);
    expect((error as WorkspaceDashboardServiceError).status).toBe(400);
    expect((error as WorkspaceDashboardServiceError).code).toBe("INVALID_PARAMS");
    expect((error as WorkspaceDashboardServiceError).fieldErrors).toEqual({ range: ["Bad."] });
    expect((error as Error).message).toBe("Not valid.");

    put.mockRejectedValue(new Error("Network Error"));
    const network = await dashboard.saveLayout("acme", []).catch((e: unknown) => e);
    expect((network as WorkspaceDashboardServiceError).status).toBe(0);
    expect((network as Error).message).toBe("Dashboard request failed (network error)");
  });

  it("builds the query from the parameters that are set", () => {
    expect(dashboardQuery({})).toEqual({});
    expect(dashboardQuery({ project_ids: [], group_by: "", limit: 5 })).toEqual({ limit: "5" });
    expect(dashboardQuery({ date_from: "2026-12-01", date_to: "2026-12-31" })).toEqual({
      date_from: "2026-12-01",
      date_to: "2026-12-31",
    });
  });
});
