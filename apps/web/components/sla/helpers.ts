/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { SlaServiceError } from "@plane/services";
import type {
  TSlaBusinessHours,
  TSlaClock,
  TSlaClockStatus,
  TSlaMetric,
  TSlaPauseState,
  TSlaPolicy,
  TSlaPolicyWrite,
  TSlaPriority,
  TSlaStateGroup,
  TSlaTimer,
} from "@plane/types";

export type TTranslate = (key: string, params?: Record<string, unknown>) => string;
export type TBadgeVariant = "neutral" | "success" | "warning" | "danger";

export const SLA_METRICS: TSlaMetric[] = ["first_response", "resolution"];
export const SLA_PRIORITIES: TSlaPriority[] = ["urgent", "high", "medium", "low", "none"];
export const WEEKDAYS = [0, 1, 2, 3, 4, 5, 6];

export const STATUS_VARIANT: Record<TSlaClockStatus, TBadgeVariant> = {
  none: "neutral",
  running: "neutral",
  warning: "warning",
  paused: "neutral",
  met: "success",
  breached: "danger",
};

/** `1d 2h`, `3h 05m`, `12m` of open (business) time; the absolute value, rounded down to the minute. */
export const formatDuration = (seconds: number | null | undefined): string => {
  if (seconds === null || seconds === undefined) return "";
  const minutes = Math.floor(Math.abs(seconds) / 60);
  const days = Math.floor(minutes / (24 * 60));
  const hours = Math.floor((minutes % (24 * 60)) / 60);
  const rest = minutes % 60;
  if (days) return `${days}d ${hours}h`;
  if (hours) return `${hours}h ${String(rest).padStart(2, "0")}m`;
  return `${rest}m`;
};

/** `90` → `{hours: 1, minutes: 30}`; null stays empty. */
export const splitMinutes = (total: number | null | undefined) =>
  total ? { hours: Math.floor(total / 60), minutes: total % 60 } : { hours: 0, minutes: 0 };

export const joinMinutes = (hours: number, minutes: number): number | null => {
  const total = Math.max(0, Math.floor(hours || 0)) * 60 + Math.max(0, Math.floor(minutes || 0));
  return total > 0 ? total : null;
};

/**
 * What one clock says, for a badge: "2h 10m left", "Overdue 3h 05m", "Paused · 1h left", "Met", "Breached".
 * `remaining_seconds` is open (business) time.
 */
export const clockText = (t: TTranslate, clock: TSlaClock): string => {
  const left = clock.remaining_seconds;
  switch (clock.status) {
    case "running":
    case "warning":
      return t("sla.clock.left", { time: formatDuration(left) });
    case "paused":
      return left !== null && left < 0
        ? t("sla.clock.paused_overdue", { time: formatDuration(left) })
        : t("sla.clock.paused_left", { time: formatDuration(left) });
    case "breached":
      if (clock.stopped_at === null && left !== null && left < 0)
        return t("sla.clock.overdue", { time: formatDuration(left) });
      return t("sla.status.breached");
    case "met":
      return t("sla.status.met");
    default:
      return t("sla.status.none");
  }
};

const URGENCY: Record<TSlaClockStatus, number> = { breached: 0, warning: 1, running: 2, paused: 3, met: 4, none: 5 };

/** A timer's clocks that are measured, the open ones first, most urgent first. */
export const timerClocks = (timer: TSlaTimer): { metric: TSlaMetric; clock: TSlaClock }[] =>
  SLA_METRICS.map((metric) => ({ metric, clock: timer[metric] }))
    .filter(({ clock }) => clock.status !== "none")
    .sort((a, b) => {
      const openA = a.clock.stopped_at === null ? 0 : 1;
      const openB = b.clock.stopped_at === null ? 0 : 1;
      return openA - openB || URGENCY[a.clock.status] - URGENCY[b.clock.status];
    });

/** A policy as the form edits it. */
export type TSlaPolicyForm = TSlaPolicyWrite;

export const DEFAULT_HOURS: TSlaBusinessHours[] = [0, 1, 2, 3, 4].map((weekday) => ({
  weekday,
  start: "09:00",
  end: "17:00",
}));

export const emptyPolicy = (timezone = "UTC"): TSlaPolicyForm => ({
  name: "",
  description: "",
  enabled: true,
  match: {},
  first_response_minutes: 60,
  resolution_minutes: 480,
  use_business_hours: false,
  timezone,
  business_hours: DEFAULT_HOURS,
  holidays: [],
  pause_states: [{ name: "Waiting on customer" }],
  warning_percent: 80,
  escalation: { channel_id: null, notify_assignees: true, on_warning: true, on_breach: true },
});

export const policyToForm = (policy: TSlaPolicy): TSlaPolicyForm => ({
  name: policy.name,
  description: policy.description,
  enabled: policy.enabled,
  match: policy.match ?? {},
  first_response_minutes: policy.first_response_minutes,
  resolution_minutes: policy.resolution_minutes,
  use_business_hours: policy.use_business_hours,
  timezone: policy.timezone,
  business_hours: policy.business_hours?.length ? policy.business_hours : DEFAULT_HOURS,
  holidays: policy.holidays ?? [],
  pause_states: policy.pause_states ?? [],
  warning_percent: policy.warning_percent,
  escalation: policy.escalation,
});

/** The form as the API takes it: empty match lists and blank rows left out. */
export const formToPayload = (form: TSlaPolicyForm): TSlaPolicyWrite => {
  const match: TSlaPolicyWrite["match"] = {};
  if (form.match.customer_ids?.length) match.customer_ids = form.match.customer_ids;
  const properties = (form.match.customer_properties ?? [])
    .map((item) => ({ property_id: item.property_id.trim(), values: item.values.map((v) => v.trim()).filter(Boolean) }))
    .filter((item) => item.property_id && item.values.length);
  if (properties.length) match.customer_properties = properties;
  if (form.match.priorities?.length) match.priorities = form.match.priorities;
  if (form.match.project_ids?.length) match.project_ids = form.match.project_ids;
  const pauseStates = form.pause_states.filter((entry: TSlaPauseState) =>
    "state_id" in entry ? !!entry.state_id : !!entry.name.trim()
  );
  return {
    ...form,
    name: form.name.trim(),
    match,
    business_hours: form.use_business_hours ? form.business_hours : [],
    holidays: form.use_business_hours ? form.holidays.filter(Boolean) : [],
    pause_states: pauseStates.map((entry): TSlaPauseState => {
      if ("state_id" in entry) return entry;
      const named: { name: string; group?: TSlaStateGroup } = { name: entry.name.trim() };
      if (entry.group) named.group = entry.group;
      return named;
    }),
  };
};

/** The words of an `SlaServiceError` for a toast or a form's top line. */
export const slaErrorMessage = (t: TTranslate, error: unknown): string => {
  if (error instanceof SlaServiceError) {
    if (error.code === "INVALID_SLA_POLICY") return t("sla.errors.invalid");
    if (error.status === 403) return t("sla.errors.forbidden");
    if (error.message && error.status) return error.message;
  }
  return t("sla.errors.generic");
};

export const slaFieldErrors = (error: unknown): Record<string, string> =>
  error instanceof SlaServiceError ? error.fieldErrors : {};

/** Field errors under a prefix: `errorsUnder(errors, "match")` gives `match`, `match.priorities`, … joined. */
export const errorsUnder = (errors: Record<string, string>, prefix: string): string | undefined => {
  const found = Object.entries(errors)
    .filter(([key]) => key === prefix || key.startsWith(`${prefix}.`) || key.startsWith(`${prefix}[`))
    .map(([, value]) => value);
  return found.length ? found.join(" ") : undefined;
};

/** A rate 0..1 as `12.5%`; `—` when nothing is decided yet. */
export const formatRate = (rate: number | null | undefined): string =>
  rate === null || rate === undefined ? "—" : `${Math.round(rate * 1000) / 10}%`;

/** Today minus `days` as `YYYY-MM-DD` (local date). */
export const isoDate = (date: Date): string =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
