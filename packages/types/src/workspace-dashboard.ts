/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

/** Workspace dashboards (`/api/workspaces/<slug>/dashboard/`): widgets aggregated server-side, and a per-user layout. */

export type TWorkspaceDashboardWidgetKey =
  | "throughput"
  | "cycle_time"
  | "work_aging"
  | "time_logged"
  | "customer_health"
  | "coding_activity";

export type TWorkspaceDashboardWidgetSize = "S" | "M" | "L";

export type TWorkspaceDashboardRange = "4w" | "12w" | "26w" | "52w";

/** The parameters a widget takes; every one is optional and the server fills in defaults. */
export type TWorkspaceDashboardWidgetParams = {
  range?: TWorkspaceDashboardRange;
  date_from?: string;
  date_to?: string;
  project_ids?: string[];
  group_by?: string;
  limit?: number;
};

export type TWorkspaceDashboardParamSchema =
  | { name: "range"; type: "choice"; choices: TWorkspaceDashboardRange[]; default: TWorkspaceDashboardRange }
  | { name: "date_from" | "date_to"; type: "date" }
  | { name: "project_ids"; type: "project_ids" }
  | { name: "group_by"; type: "choice"; choices: string[]; default: string }
  | { name: "limit"; type: "integer"; min: number; max: number; default: number };

export type TWorkspaceDashboardChart = "stacked_bar" | "bar" | "table";

export type TWorkspaceDashboardUnit = "items" | "days" | "minutes" | "jobs";

export type TWorkspaceDashboardWidgetDefinition = {
  key: TWorkspaceDashboardWidgetKey;
  title: string;
  description: string;
  params: TWorkspaceDashboardParamSchema[];
  chart: TWorkspaceDashboardChart;
  unit: TWorkspaceDashboardUnit;
  sizes: TWorkspaceDashboardWidgetSize[];
  default_size: TWorkspaceDashboardWidgetSize;
  min_role: "member" | "admin";
  notes: string[];
};

export type TWorkspaceDashboardLayoutItem = {
  id: string;
  widget: TWorkspaceDashboardWidgetKey;
  size: TWorkspaceDashboardWidgetSize;
  params: TWorkspaceDashboardWidgetParams;
};

export type TWorkspaceDashboardLayout = {
  widgets: TWorkspaceDashboardLayoutItem[];
  is_default: boolean;
  updated_at: string | null;
};

export type TWorkspaceDashboardSeries = {
  /** A project id, a member id, a state group, a status...; null for "none" (e.g. a removed member). */
  key: string | null;
  label: string;
  values: (number | null)[];
};

/** A widget's chart-ready data. `categories` are the x values (week Mondays, age buckets, projects, customers). */
export type TWorkspaceDashboardWidgetData = {
  widget: TWorkspaceDashboardWidgetKey;
  chart: TWorkspaceDashboardChart;
  unit: TWorkspaceDashboardUnit;
  params: TWorkspaceDashboardWidgetParams & { range?: TWorkspaceDashboardRange | null };
  timezone: string;
  generated_at: string;
  cached: boolean;
  categories: string[];
  series: TWorkspaceDashboardSeries[];
  rows?: Record<string, string | number | null>[];
  summary: Record<string, string | number | boolean | null>;
};
