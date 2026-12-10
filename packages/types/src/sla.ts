/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

/** SLA policies and the timers they put on customer requests (`plane.sla` in the API). */

export type TSlaMetric = "first_response" | "resolution";

export type TSlaPriority = "none" | "low" | "medium" | "high" | "urgent";

export type TSlaStateGroup = "backlog" | "unstarted" | "started" | "triage";

/** Open hours of one weekday (0 Monday … 6 Sunday), local `HH:MM`, the end up to `24:00`. */
export type TSlaBusinessHours = { weekday: number; start: string; end: string };

/** A state that pauses both clocks: one project's state, or any state with this name (and group). */
export type TSlaPauseState = { state_id: string } | { name: string; group?: TSlaStateGroup };

export type TSlaMatch = {
  customer_ids?: string[];
  customer_properties?: { property_id: string; values: string[] }[];
  priorities?: TSlaPriority[];
  project_ids?: string[];
};

export type TSlaEscalation = {
  channel_id: string | null;
  notify_assignees: boolean;
  on_warning: boolean;
  on_breach: boolean;
};

export type TSlaPolicy = {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  sort_order: number;
  version: number;
  match: TSlaMatch;
  first_response_minutes: number | null;
  resolution_minutes: number | null;
  use_business_hours: boolean;
  timezone: string;
  business_hours: TSlaBusinessHours[];
  holidays: string[];
  pause_states: TSlaPauseState[];
  warning_percent: number;
  escalation: TSlaEscalation;
  created_at: string;
  updated_at: string;
};

/** What a create or change sends: every field but the server's. */
export type TSlaPolicyWrite = Omit<TSlaPolicy, "id" | "sort_order" | "version" | "created_at" | "updated_at">;

/** A clock's status: not measured, running, past its warning, paused, stopped in time, or past its target. */
export type TSlaClockStatus = "none" | "running" | "warning" | "paused" | "met" | "breached";

export type TSlaClock = {
  status: TSlaClockStatus;
  target_minutes: number | null;
  /** Open (business) time so far. */
  elapsed_seconds: number | null;
  /** Open time left; negative when overdue by that much. */
  remaining_seconds: number | null;
  due_at: string | null;
  warn_at: string | null;
  stopped_at: string | null;
  warned_at: string | null;
  breached_at: string | null;
};

export type TSlaEvent = {
  id: string;
  metric: TSlaMetric;
  kind: "warning" | "breached";
  crossed_at: string;
  silent: boolean;
  escalated_at: string | null;
  escalation_result: Record<string, unknown>;
};

export type TSlaTimer = {
  id: string;
  /** The worst of its two clocks. */
  status: TSlaClockStatus;
  paused: boolean;
  closed: boolean;
  reopened_count: number;
  started_at: string;
  policy: { id: string; name: string } | null;
  policy_name: string;
  work_item: { id: string; project_id: string; key: string; name: string } | null;
  /** Workspace admins only; null for members. */
  customer: { id: string; name: string } | null;
  customer_request: { id: string; name: string } | null;
  first_response: TSlaClock;
  resolution: TSlaClock;
  updated_at: string | null;
  /** Timer detail only. */
  events?: TSlaEvent[];
};

/** The most urgent clock of a work item, for list views (`sla-badges`). */
export type TSlaBadge = {
  timer_id: string;
  status: TSlaClockStatus;
  metric: TSlaMetric;
  first_response: TSlaClock;
  resolution: TSlaClock;
  due_at: string | null;
  remaining_seconds: number | null;
  clock_status: TSlaClockStatus;
  policy_name: string;
};

export type TSlaTimerFilter = "open" | "closed" | "running" | "warning" | "paused" | "breached" | "met";

export type TSlaReportCounts = {
  total: number;
  open: number;
  met: number;
  breached: number;
  first_response_breached: number;
  resolution_breached: number;
  /** breached / (met + breached); null when nothing is decided yet. */
  breach_rate: number | null;
};

export type TSlaReport = {
  from: string;
  to: string;
  open_by_status: { running: number; warning: number; paused: number; breached: number };
  totals: TSlaReportCounts;
  by_policy: (TSlaReportCounts & { policy_id: string | null; policy_name: string })[];
  by_customer: (TSlaReportCounts & { customer_id: string; customer_name: string })[];
  by_month: (TSlaReportCounts & { month: string })[];
};

export type TSlaReportQuery = {
  from?: string;
  to?: string;
  policy_id?: string;
  customer_id?: string;
  status?: TSlaTimerFilter;
};

export type TSlaErrorCode = "INVALID_SLA_POLICY";
