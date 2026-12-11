/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { Mock } from "vitest";
import { vi } from "vitest";
import type {
  TWorkspaceDashboardParamSchema,
  TWorkspaceDashboardLayout,
  TWorkspaceDashboardLayoutItem,
  TWorkspaceDashboardWidgetData,
  TWorkspaceDashboardWidgetDefinition,
  TWorkspaceDashboardWidgetKey,
} from "@plane/types";
import type { TWorkspaceDashboardStoreService } from "@/store/workspace-dashboard.store";

const RANGE: TWorkspaceDashboardParamSchema = {
  name: "range",
  type: "choice",
  choices: ["4w", "12w", "26w", "52w"],
  default: "12w",
};
const DATES: TWorkspaceDashboardParamSchema[] = [
  { name: "date_from", type: "date" },
  { name: "date_to", type: "date" },
];
const PROJECTS: TWorkspaceDashboardParamSchema = { name: "project_ids", type: "project_ids" };
const group = (...choices: string[]): TWorkspaceDashboardParamSchema => ({
  name: "group_by",
  type: "choice",
  choices,
  default: choices[0],
});

const SPECS: Record<TWorkspaceDashboardWidgetKey, Partial<TWorkspaceDashboardWidgetDefinition>> = {
  throughput: { title: "Throughput", params: [RANGE, ...DATES, PROJECTS, group("project", "priority")] },
  cycle_time: {
    title: "Cycle time",
    chart: "bar",
    unit: "days",
    params: [RANGE, ...DATES, PROJECTS, group("project", "priority")],
  },
  work_aging: { title: "Work aging", params: [PROJECTS, group("state_group", "project", "priority")] },
  time_logged: {
    title: "Time logged",
    unit: "minutes",
    params: [RANGE, ...DATES, PROJECTS, group("member", "project")],
  },
  customer_health: {
    title: "Customer health",
    chart: "table",
    default_size: "L",
    params: [PROJECTS, { name: "limit", type: "integer", min: 1, max: 50, default: 10 }],
  },
  coding_activity: {
    title: "Coding activity",
    unit: "jobs",
    default_size: "L",
    params: [RANGE, ...DATES, PROJECTS, group("status", "agent", "action", "outcome")],
  },
};

export const makeDefinition = (key: TWorkspaceDashboardWidgetKey): TWorkspaceDashboardWidgetDefinition => ({
  key,
  title: key,
  description: "",
  params: [],
  chart: "stacked_bar",
  unit: "items",
  sizes: ["S", "M", "L"],
  default_size: "M",
  min_role: "member",
  notes: [],
  ...SPECS[key],
});

export const DEFINITIONS = (Object.keys(SPECS) as TWorkspaceDashboardWidgetKey[]).map(makeDefinition);

export const makeLayout = (widgets: TWorkspaceDashboardLayoutItem[], isDefault = false): TWorkspaceDashboardLayout => ({
  widgets,
  is_default: isDefault,
  updated_at: isDefault ? null : "2026-12-10T00:00:00Z",
});

export const makeData = (overrides: Partial<TWorkspaceDashboardWidgetData> = {}): TWorkspaceDashboardWidgetData => ({
  widget: "throughput",
  chart: "stacked_bar",
  unit: "items",
  params: { range: "12w", date_from: "2026-12-21", date_to: "2027-01-10", group_by: "project" },
  timezone: "UTC",
  generated_at: "2026-12-10T00:00:00Z",
  cached: false,
  categories: ["2026-12-21", "2026-12-28", "2027-01-04"],
  series: [
    { key: "p-a", label: "Alpha", values: [1, 2, 2] },
    { key: "p-b", label: "Beta", values: [0, 1, 0] },
  ],
  summary: { total: 6, weekly_average: 2 },
  ...overrides,
});

/** The fake service: every method a `vi.fn()` the test can inspect or re-program. */
export type TFakeDashboardService = {
  [K in keyof TWorkspaceDashboardStoreService]: Mock<TWorkspaceDashboardStoreService[K]>;
};

export const fakeDashboardService = (overrides: Partial<TFakeDashboardService> = {}): TFakeDashboardService => ({
  listWidgets: vi.fn<TWorkspaceDashboardStoreService["listWidgets"]>().mockResolvedValue(DEFINITIONS),
  getWidgetData: vi.fn<TWorkspaceDashboardStoreService["getWidgetData"]>().mockResolvedValue(makeData()),
  getLayout: vi.fn<TWorkspaceDashboardStoreService["getLayout"]>().mockResolvedValue(makeLayout([], true)),
  saveLayout: vi.fn<TWorkspaceDashboardStoreService["saveLayout"]>(async (_slug, widgets) => makeLayout(widgets)),
  resetLayout: vi.fn<TWorkspaceDashboardStoreService["resetLayout"]>().mockResolvedValue(makeLayout([], true)),
  ...overrides,
});
