/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { TUsageCapStatus, TUsageMeasure } from "@plane/types";

/** What a missing cost shows: the model has no price yet (or nothing reported tokens). */
export const NO_COST = "–";

/** 950 → "950", 12_345 → "12.3k", 2_500_000 → "2.5M". */
export const formatTokens = (value: number): string => {
  const abs = Math.abs(value);
  if (abs >= 1_000_000_000) return `${(value / 1_000_000_000).toFixed(1).replace(/\.0$/, "")}B`;
  if (abs >= 1_000_000) return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (abs >= 1_000) return `${(value / 1_000).toFixed(1).replace(/\.0$/, "")}k`;
  return String(value);
};

/** US dollars, or "–" when there is no estimate. A cost under a cent shows as "<$0.01". */
export const formatCost = (value: number | null | undefined): string => {
  if (value === null || value === undefined) return NO_COST;
  if (value > 0 && value < 0.01) return "<$0.01";
  return `$${value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};

/** 45_000 → "45s", 190_000 → "3m 10s", 3_900_000 → "1h 5m". */
export const formatDuration = (ms: number | null | undefined): string => {
  if (ms === null || ms === undefined) return NO_COST;
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return seconds % 60 ? `${minutes}m ${seconds % 60}s` : `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return minutes % 60 ? `${hours}h ${minutes % 60}m` : `${hours}h`;
};

/** A cap's limit or use, in its measure's unit. */
export const formatMeasure = (measure: TUsageMeasure, value: number): string =>
  measure === "cost_usd" ? formatCost(value) : measure === "tokens" ? formatTokens(value) : String(value);

/** How full a cap is, 0–100. A cap of 0 is full. */
export const capPercent = (cap: Pick<TUsageCapStatus, "used" | "limit">): number =>
  cap.limit <= 0 ? 100 : Math.min(100, Math.round((cap.used / cap.limit) * 100));

/** A month key (`2026-11`) as "Nov 2026". */
export const monthLabel = (key: string | null): string => {
  if (!key) return "";
  const [year, month] = key.split("-").map(Number);
  if (!year || !month) return key;
  return new Date(Date.UTC(year, month - 1, 1)).toLocaleString("en-US", {
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
};

/** The year and month (1–12) `now` falls in, in `timeZone` (UTC when it is missing or unknown). */
const monthIn = (now: Date, timeZone?: string): [number, number] => {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: timeZone || "UTC",
      year: "numeric",
      month: "numeric",
    }).formatToParts(now);
    const year = Number(parts.find((part) => part.type === "year")?.value);
    const month = Number(parts.find((part) => part.type === "month")?.value);
    if (year && month) return [year, month];
  } catch {
    // An unknown time zone: as the API does, UTC.
  }
  return [now.getUTCFullYear(), now.getUTCMonth() + 1];
};

/**
 * The `from` month for the last `months` months, this one included (`YYYY-MM`). Months are the workspace's (its
 * `timeZone`), as the API counts them: in UTC, "this month" would be the wrong one for hours around a month's turn.
 */
export const monthsBack = (months: number, now = new Date(), timeZone?: string): string => {
  const [year, month] = monthIn(now, timeZone);
  const index = year * 12 + (month - 1) - (months - 1);
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`;
};

/** A `YYYY-MM` key as a count of months, or NaN. */
const monthIndex = (key: string) => {
  const [year, month] = key.split("-").map(Number);
  return year && month ? year * 12 + month - 1 : NaN;
};

/**
 * Tokens for every month from `from` to `to` (`YYYY-MM`, inclusive), 0 for the months without usage (the API returns
 * only months with records), so the chart shows the gaps instead of closing them up.
 */
export const fillMonths = (rows: { key: string | null; tokens: number }[], from: string, to: string) => {
  const tokens = new Map(rows.map((row) => [row.key ?? "", row.tokens]));
  const first = monthIndex(from);
  const last = monthIndex(to);
  // A bad range (or a long one): only the months that have usage.
  if (Number.isNaN(first) || Number.isNaN(last) || last < first || last - first > 36) {
    return rows.map((row) => ({ key: row.key ?? "", tokens: row.tokens }));
  }
  const months = [];
  for (let at = first; at <= last; at += 1) {
    const key = `${Math.floor(at / 12)}-${String((at % 12) + 1).padStart(2, "0")}`;
    months.push({ key, tokens: tokens.get(key) ?? 0 });
  }
  return months;
};

/** A limit typed in a field: "" is no limit; anything that is not a non-negative number is invalid (undefined). */
export const parseLimit = (value: string, decimals = false): number | null | undefined => {
  const trimmed = value.trim().replace(/,/g, "");
  if (!trimmed) return null;
  if (!(decimals ? /^\d+(\.\d{1,2})?$/ : /^\d+$/).test(trimmed)) return undefined;
  return Number(trimmed);
};
