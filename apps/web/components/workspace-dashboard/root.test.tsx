/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspaceDashboardServiceError } from "@plane/services";
import type { TWorkspaceDashboardLayoutItem } from "@plane/types";
import { WorkspaceDashboardStore } from "@/store/workspace-dashboard.store";
import { fakeDashboardService, makeData, makeLayout } from "./test-utils";

const mocks = vi.hoisted(() => ({ store: undefined as unknown, setToast: vi.fn() }));

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) => (params ? `${key} ${JSON.stringify(params)}` : key),
  }),
}));
vi.mock("@plane/blocks/toast", () => ({ setToast: mocks.setToast }));
vi.mock("next-themes", () => ({ useTheme: () => ({ resolvedTheme: "light" }) }));
// recharts draws nothing at jsdom's zero size; stand in with the bars it was given.
vi.mock("@plane/blocks/charts/bar-chart", () => ({
  BarChart: ({ bars }: { bars: { key: string; label: string; fill: string }[] }) => (
    <ul data-testid="bar-chart">
      {bars.map((bar) => (
        <li key={bar.key} data-fill={bar.fill}>
          {bar.label}
        </li>
      ))}
    </ul>
  ),
}));
vi.mock("@/hooks/store/use-workspace-dashboard", () => ({ useWorkspaceDashboard: () => mocks.store }));
vi.mock("@/hooks/store/use-project", () => ({
  useProject: () => ({
    joinedProjectIds: ["p-a", "p-b"],
    getPartialProjectById: (id: string) => ({ id, name: id === "p-a" ? "Alpha" : "Beta" }),
  }),
}));

// oxlint-disable-next-line import/first -- the module under test must load after the mocks
import { WorkspaceDashboardRoot } from "./root";

const item = (
  id: string,
  widget: TWorkspaceDashboardLayoutItem["widget"],
  extra = {}
): TWorkspaceDashboardLayoutItem => ({
  id,
  widget,
  size: "M",
  params: {},
  ...extra,
});

function setup(widgets: TWorkspaceDashboardLayoutItem[], overrides: Parameters<typeof fakeDashboardService>[0] = {}) {
  const service = fakeDashboardService({ getLayout: vi.fn().mockResolvedValue(makeLayout(widgets)), ...overrides });
  mocks.store = new WorkspaceDashboardStore({ service });
  render(<WorkspaceDashboardRoot workspaceSlug="acme" />);
  return service;
}

const cards = () => screen.queryAllByTestId("dashboard-widget");
const card = (widget: string) => within(cards().find((c) => c.getAttribute("data-widget") === widget)!);

describe("WorkspaceDashboardRoot", () => {
  beforeEach(() => vi.clearAllMocks());

  it("shows the widgets in layout order with their headline numbers, chart and table", async () => {
    const service = setup([item("a", "throughput"), item("b", "cycle_time", { size: "L" })]);
    await waitFor(() => expect(cards()).toHaveLength(2));
    expect(cards().map((c) => c.getAttribute("data-widget"))).toEqual(["throughput", "cycle_time"]);
    expect(cards()[1].className).toContain("lg:col-span-12");
    expect(service.getWidgetData).toHaveBeenCalledWith("acme", "throughput", {}, false);

    const throughput = card("throughput");
    await waitFor(() => expect(throughput.getByText("6")).toBeTruthy());
    expect(throughput.getByText("workspace_dashboard.summary.total")).toBeTruthy();
    expect(throughput.getByRole("img").getAttribute("aria-label")).toContain("workspace_dashboard.chart_label");
    // Series in a stable order, each with its own palette colour.
    const bars = throughput.getAllByRole("listitem");
    expect(bars.map((bar) => bar.textContent)).toEqual(["Alpha", "Beta"]);
    expect(bars[0].getAttribute("data-fill")).not.toBe(bars[1].getAttribute("data-fill"));
    // The same numbers as a table, for screen readers.
    const table = throughput.getByRole("table");
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((th) => th.textContent)
    ).toEqual(["workspace_dashboard.table.week", "Alpha", "Beta"]);
    expect(within(table).getAllByRole("row")).toHaveLength(4);
  });

  it("switches a chart to a visible table and back", async () => {
    setup([item("a", "throughput")]);
    const toggle = await screen.findByRole("button", { name: "workspace_dashboard.actions.show_table" });
    expect(screen.getByRole("table").className).toContain("sr-only");
    fireEvent.click(toggle);
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.getByRole("table").className).not.toContain("sr-only");
    expect(screen.getByRole("button", { name: "workspace_dashboard.actions.show_chart" })).toBeTruthy();
  });

  it("shows an empty widget as empty", async () => {
    setup([item("a", "throughput")], {
      getWidgetData: vi.fn().mockResolvedValue(makeData({ series: [], summary: { total: 0, weekly_average: 0 } })),
    });
    expect(await screen.findByText("workspace_dashboard.states.empty")).toBeTruthy();
    expect(screen.queryByRole("img")).toBeNull();
  });

  it("shows a widget that failed, and retries it without the cache", async () => {
    const service = setup([item("a", "throughput")], {
      getWidgetData: vi
        .fn()
        .mockRejectedValueOnce(new WorkspaceDashboardServiceError(500, {}))
        .mockResolvedValueOnce(makeData()),
    });
    expect(await screen.findByText("workspace_dashboard.states.error")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "workspace_dashboard.actions.retry" }));
    await waitFor(() => expect(screen.queryByText("workspace_dashboard.states.error")).toBeNull());
    expect(service.getWidgetData).toHaveBeenLastCalledWith("acme", "throughput", {}, true);
  });

  it("shows a loading widget while its data is on the way", async () => {
    setup([item("a", "throughput")], { getWidgetData: vi.fn().mockReturnValue(new Promise(() => {})) });
    await waitFor(() => expect(cards()).toHaveLength(1));
    expect(screen.getByLabelText("workspace_dashboard.states.loading")).toBeTruthy();
  });

  it("says so when the dashboard cannot load", async () => {
    setup([], { getLayout: vi.fn().mockRejectedValue(new WorkspaceDashboardServiceError(403, {})) });
    expect(await screen.findByText("workspace_dashboard.states.load_failed")).toBeTruthy();
  });

  it("adds a widget from the menu", async () => {
    const service = setup([]);
    expect(await screen.findByText("workspace_dashboard.no_widgets")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "workspace_dashboard.add_widget" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "workspace_dashboard.widgets.coding_activity.title" }));
    await waitFor(() => expect(cards()).toHaveLength(1));
    expect(service.saveLayout).toHaveBeenCalledWith("acme", [
      expect.objectContaining({ widget: "coding_activity", size: "L", params: {} }),
    ]);
  });

  it("asks in Plane's confirm dialog before resetting the layout", async () => {
    const confirm = vi.spyOn(window, "confirm");
    const service = setup([item("a", "throughput")]);
    await waitFor(() => expect(cards()).toHaveLength(1));
    const open = () => fireEvent.click(screen.getByRole("button", { name: "workspace_dashboard.reset_layout" }));

    open();
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText("workspace_dashboard.reset_confirm")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(service.resetLayout).not.toHaveBeenCalled();

    open();
    const again = await screen.findByRole("alertdialog");
    fireEvent.click(within(again).getByRole("button", { name: "workspace_dashboard.reset_layout" }));
    await waitFor(() => expect(service.resetLayout).toHaveBeenCalledWith("acme"));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(await screen.findByText("workspace_dashboard.no_widgets")).toBeTruthy();
    expect(confirm).not.toHaveBeenCalled();
  });

  it("moves, resizes, filters and removes a widget", async () => {
    const service = setup([item("a", "throughput"), item("b", "work_aging")]);
    await waitFor(() => expect(cards()).toHaveLength(2));
    const aging = card("work_aging");
    expect(aging.getByRole("button", { name: "workspace_dashboard.actions.move_down" })).toHaveProperty(
      "disabled",
      true
    );
    fireEvent.click(aging.getByRole("button", { name: "workspace_dashboard.actions.move_up" }));
    await waitFor(() => expect(cards()[0].getAttribute("data-widget")).toBe("work_aging"));

    fireEvent.change(card("work_aging").getByLabelText("workspace_dashboard.actions.size"), { target: { value: "L" } });
    await waitFor(() => expect(cards()[0].className).toContain("lg:col-span-12"));

    fireEvent.change(card("throughput").getByLabelText("workspace_dashboard.params.range"), {
      target: { value: "4w" },
    });
    fireEvent.change(card("throughput").getByLabelText("workspace_dashboard.params.project"), {
      target: { value: "p-b" },
    });
    fireEvent.change(card("throughput").getByLabelText("workspace_dashboard.params.group_by"), {
      target: { value: "priority" },
    });
    await waitFor(() =>
      expect(service.getWidgetData).toHaveBeenLastCalledWith(
        "acme",
        "throughput",
        { range: "4w", project_ids: ["p-b"], group_by: "priority" },
        false
      )
    );
    // Work aging has no date range.
    expect(card("work_aging").queryByLabelText("workspace_dashboard.params.range")).toBeNull();

    fireEvent.click(card("throughput").getByRole("button", { name: "workspace_dashboard.actions.remove" }));
    await waitFor(() => expect(cards()).toHaveLength(1));
    expect(service.saveLayout).toHaveBeenLastCalledWith("acme", [expect.objectContaining({ id: "b", size: "L" })]);
  });

  it("puts a refused change back and says the dashboard was not saved", async () => {
    setup([item("a", "throughput"), item("b", "work_aging")], {
      saveLayout: vi.fn().mockRejectedValue(new WorkspaceDashboardServiceError(400, {})),
    });
    await waitFor(() => expect(cards()).toHaveLength(2));
    fireEvent.click(card("throughput").getByRole("button", { name: "workspace_dashboard.actions.remove" }));
    await waitFor(() =>
      expect(mocks.setToast).toHaveBeenCalledWith({ type: "error", title: "workspace_dashboard.states.save_failed" })
    );
    expect(cards()).toHaveLength(2);
  });

  it("lists customers with their open requests and linked work items", async () => {
    setup([item("c", "customer_health", { size: "L" })], {
      getWidgetData: vi.fn().mockResolvedValue(
        makeData({
          widget: "customer_health",
          chart: "table",
          categories: ["Acme", "Globex"],
          series: [],
          rows: [
            {
              customer_id: "c1",
              name: "Acme",
              open_requests: 2,
              oldest_open_request_days: 10,
              items_open: 2,
              items_done: 1,
            },
            {
              customer_id: "c2",
              name: "Globex",
              open_requests: 1,
              oldest_open_request_days: null,
              items_open: 0,
              items_done: 0,
            },
          ],
          summary: { customers: 2, with_open_requests: 2, open_requests: 3 },
        })
      ),
    });
    const rows = await screen.findAllByTestId("customer-row");
    expect(rows.map((row) => row.textContent)).toEqual([
      'Acme2workspace_dashboard.days_value {"count":10}2 · 1',
      "Globex1–0 · 0",
    ]);
    expect(screen.getByLabelText("workspace_dashboard.params.limit")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "workspace_dashboard.actions.show_table" })).toBeNull();
  });

  it("shows coding jobs by agent with success rate and run time", async () => {
    setup([item("j", "coding_activity")], {
      getWidgetData: vi.fn().mockResolvedValue(
        makeData({
          widget: "coding_activity",
          unit: "jobs",
          params: { group_by: "status" },
          series: [
            { key: "finished", label: "Finished", values: [1, 3, 0] },
            { key: "cancelled", label: "Cancelled", values: [0, 0, 1] },
          ],
          rows: [
            {
              agent: "claude",
              label: "Claude",
              jobs: 3,
              ended: 3,
              succeeded: 2,
              success_rate: 0.6667,
              median_seconds: 600,
            },
          ],
          summary: { jobs: 3, ended: 3, succeeded: 2, success_rate: 0.6667, median_seconds: 600 },
        })
      ),
    });
    const row = await screen.findByTestId("agent-row");
    expect(row.textContent).toBe("Claude32 / 367%10m");
    // Status keeps its fixed order (finished before cancelled), whatever the totals.
    expect(screen.getAllByRole("listitem").map((li) => li.textContent)).toEqual(["Finished", "Cancelled"]);
  });

  it("shows time in hours and minutes, and whose time it is", async () => {
    setup([item("t", "time_logged")], {
      getWidgetData: vi.fn().mockResolvedValue(
        makeData({
          widget: "time_logged",
          unit: "minutes",
          params: { group_by: "member" },
          series: [{ key: null, label: "", values: [90, 0, 45] }],
          summary: { total_minutes: 135, day_field: "logged_on" },
        })
      ),
    });
    expect(await screen.findByText("2h 15m")).toBeTruthy();
    expect(screen.getByText(/workspace_dashboard.summary.includes_others/)).toBeTruthy();
    // Counted by the day worked (logged_on): no "by the day each log was written" note.
    expect(screen.queryByText(/day_field_note/)).toBeNull();
    const table = screen.getByRole("table");
    expect(within(table).getByText("workspace_dashboard.unknown_member")).toBeTruthy();
    expect(within(table).getByText("1h 30m")).toBeTruthy();
  });
});
