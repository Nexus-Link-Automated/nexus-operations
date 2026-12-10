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

/** The `from` month for the last `months` months, this one included (`YYYY-MM`). */
export const monthsBack = (months: number, now = new Date()): string => {
  const date = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (months - 1), 1));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
};

/** A limit typed in a field: "" is no limit; anything that is not a non-negative number is invalid (undefined). */
export const parseLimit = (value: string, decimals = false): number | null | undefined => {
  const trimmed = value.trim().replace(/,/g, "");
  if (!trimmed) return null;
  if (!(decimals ? /^\d+(\.\d{1,2})?$/ : /^\d+$/).test(trimmed)) return undefined;
  return Number(trimmed);
};
