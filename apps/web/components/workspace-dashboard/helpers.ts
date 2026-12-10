/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type {
  TWorkspaceDashboardSeries,
  TWorkspaceDashboardUnit,
  TWorkspaceDashboardWidgetData,
  TWorkspaceDashboardWidgetSize,
} from "@plane/types";

/** At most this many series get their own colour; the rest fold into "Other". */
export const MAX_SERIES = 8;
export const OTHER_KEY = "__other__";

/** Grid columns a widget spans at each size (on a 12-column grid from the `lg` breakpoint; full width below). */
export const SIZE_CLASS: Record<TWorkspaceDashboardWidgetSize, string> = {
  S: "lg:col-span-4",
  M: "lg:col-span-6",
  L: "lg:col-span-12",
};

/** Groups whose values are a fixed set: each value keeps its own colour slot, whatever else is shown. */
export const FIXED_ORDER: Record<string, (string | null)[]> = {
  state_group: ["backlog", "unstarted", "started"],
  priority: ["urgent", "high", "medium", "low", "none"],
  status: ["queued", "running", "needs_input", "finished", "cancelled"],
  agent: ["codex", "claude"],
  action: ["fix_bug", "write_test", "write_and_run_test"],
  outcome: ["fixed", "could_not_fix", "test_written", "test_passed", "bug_found", "job_error", null],
};

export type TColouredSeries = TWorkspaceDashboardSeries & { slot: number };

/** `array.toSorted(compare)`, which the web app's TS lib (ES2022) does not have yet. */
const sortedCopy = <T>(array: T[], compare: (a: T, b: T) => number): T[] => {
  const copy = [...array];
  // oxlint-disable-next-line unicorn/no-array-sort -- sorts the copy made above
  copy.sort(compare);
  return copy;
};

const total = (s: TWorkspaceDashboardSeries) => s.values.reduce<number>((sum, v) => sum + (v ?? 0), 0);

const withSlot = (s: TWorkspaceDashboardSeries, slot: number): TColouredSeries => ({
  key: s.key,
  label: s.label,
  values: s.values,
  slot,
});

/**
 * Series in a stable order with a colour slot each (-1: the neutral "Other"). A fixed set (`FIXED_ORDER`) keeps
 * each value's slot; otherwise series are ordered by label, so totals changing never repaint them. Past
 * `MAX_SERIES`, the smallest fold into one "Other" series.
 */
export const colourSeries = (
  series: TWorkspaceDashboardSeries[],
  otherLabel: string,
  groupBy?: string
): TColouredSeries[] => {
  const fixed = groupBy ? FIXED_ORDER[groupBy] : undefined;
  if (fixed) {
    const position = (s: TWorkspaceDashboardSeries) => {
      const index = fixed.indexOf(s.key);
      return index < 0 ? fixed.length : index;
    };
    return sortedCopy(series, (a, b) => position(a) - position(b)).map((s) =>
      withSlot(s, Math.min(position(s), MAX_SERIES - 1))
    );
  }
  let kept = series;
  let other: TColouredSeries | null = null;
  if (series.length > MAX_SERIES) {
    const bySize = sortedCopy(series, (a, b) => total(b) - total(a));
    kept = bySize.slice(0, MAX_SERIES - 1);
    const rest = bySize.slice(MAX_SERIES - 1);
    other = {
      key: OTHER_KEY,
      label: otherLabel,
      values: rest[0].values.map((_, i) => rest.reduce((sum, s) => sum + (s.values[i] ?? 0), 0)),
      slot: -1,
    };
  }
  const ordered = sortedCopy(
    kept,
    (a, b) => a.label.localeCompare(b.label) || String(a.key ?? "").localeCompare(String(b.key ?? ""))
  ).map((s, slot) => withSlot(s, slot));
  return other ? [...ordered, other] : ordered;
};

/** A chart-safe data key for a series (recharts reads keys as paths, so no dots). */
export const seriesDataKey = (index: number) => `s${index}`;

/** Rows for recharts: one per category, with each series' value under `s<index>`. */
export const toChartRows = (
  categories: string[],
  series: TWorkspaceDashboardSeries[],
  categoryLabel: (category: string) => string
) =>
  categories.map((category, i) => {
    const row: Record<string, string | number> = { key: category, name: categoryLabel(category) };
    series.forEach((s, index) => {
      row[seriesDataKey(index)] = s.values[i] ?? 0;
    });
    return row;
  });

/** "Dec 28" for a week starting 2026-12-28 (a date, shown as written, whatever the browser's zone). */
export const formatWeek = (isoDate: string, locale?: string) => {
  const [year, month, day] = isoDate.split("-").map(Number);
  if (!year || !month || !day) return isoDate;
  return new Intl.DateTimeFormat(locale, { month: "short", day: "numeric", timeZone: "UTC" }).format(
    new Date(Date.UTC(year, month - 1, day))
  );
};

/** "2h 5m" from minutes. */
export const formatMinutes = (minutes: number) => {
  const whole = Math.round(minutes);
  const hours = Math.floor(whole / 60);
  const rest = whole % 60;
  if (!hours) return `${rest}m`;
  return rest ? `${hours}h ${rest}m` : `${hours}h`;
};

/** "3m 20s", "1h 5m" from seconds. */
export const formatSeconds = (seconds: number) => {
  const whole = Math.round(seconds);
  if (whole < 60) return `${whole}s`;
  if (whole < 3600) {
    const rest = whole % 60;
    return rest ? `${Math.floor(whole / 60)}m ${rest}s` : `${Math.floor(whole / 60)}m`;
  }
  return formatMinutes(whole / 60);
};

/** A value in the widget's unit, for tooltips, tables and tiles. */
export const formatValue = (unit: TWorkspaceDashboardUnit, value: number | null | undefined) => {
  if (value === null || value === undefined) return "–";
  if (unit === "minutes") return formatMinutes(value);
  if (unit === "days") return `${Number.isInteger(value) ? value : value.toFixed(1)} d`;
  return String(value);
};

/** "62%" from 0.6234; "–" when there is no rate yet. */
export const formatRate = (rate: number | null | undefined) =>
  rate === null || rate === undefined ? "–" : `${Math.round(rate * 100)}%`;

/** True when the widget has nothing to show. */
export const isEmpty = (data: TWorkspaceDashboardWidgetData) => {
  if (data.rows) return data.rows.length === 0;
  return data.series.every((s) => s.values.every((v) => !v));
};

/** The project ids a widget is filtered to, as a select value: "" for all. */
export const singleProject = (projectIds: string[] | undefined) => (projectIds?.length === 1 ? projectIds[0] : "");

/** Whether a resolved theme is dark: Plane's "dark" and "dark-contrast" both are. */
export const isDarkTheme = (resolvedTheme: string | undefined) => Boolean(resolvedTheme?.startsWith("dark"));
