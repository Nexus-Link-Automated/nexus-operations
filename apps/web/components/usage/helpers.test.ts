/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { describe, expect, it } from "vitest";
import {
  capPercent,
  formatCost,
  formatDuration,
  formatMeasure,
  formatTokens,
  monthLabel,
  fillMonths,
  monthsBack,
  parseLimit,
} from "./helpers";

describe("usage helpers", () => {
  it("formats tokens, costs and durations", () => {
    expect(formatTokens(950)).toBe("950");
    expect(formatTokens(12_345)).toBe("12.3k");
    expect(formatTokens(2_000_000)).toBe("2M");
    expect(formatTokens(1_500_000_000)).toBe("1.5B");
    expect(formatCost(null)).toBe("–");
    expect(formatCost(0)).toBe("$0.00");
    expect(formatCost(0.004)).toBe("<$0.01");
    expect(formatCost(1234.5)).toBe("$1,234.50");
    expect(formatDuration(null)).toBe("–");
    expect(formatDuration(45_000)).toBe("45s");
    expect(formatDuration(190_000)).toBe("3m 10s");
    expect(formatDuration(120_000)).toBe("2m");
    expect(formatDuration(3_900_000)).toBe("1h 5m");
  });

  it("formats a cap's measure and how full it is", () => {
    expect(formatMeasure("cost_usd", 5)).toBe("$5.00");
    expect(formatMeasure("tokens", 1_000_000)).toBe("1M");
    expect(formatMeasure("coding_jobs", 3)).toBe("3");
    expect(capPercent({ used: 50, limit: 200 })).toBe(25);
    expect(capPercent({ used: 300, limit: 200 })).toBe(100);
    expect(capPercent({ used: 0, limit: 0 })).toBe(100);
  });

  it("names months and counts back from this one", () => {
    expect(monthLabel("2026-11")).toBe("Nov 2026");
    expect(monthLabel(null)).toBe("");
    expect(monthsBack(6, new Date(Date.UTC(2026, 1, 15)))).toBe("2025-09");
    expect(monthsBack(1, new Date(Date.UTC(2026, 11, 31)))).toBe("2026-12");
  });

  it("fills the months without usage in a range with 0", () => {
    const rows = [
      { key: "2026-10", tokens: 5 },
      { key: "2026-12", tokens: 7 },
    ];
    expect(fillMonths(rows, "2026-09", "2027-01")).toEqual([
      { key: "2026-09", tokens: 0 },
      { key: "2026-10", tokens: 5 },
      { key: "2026-11", tokens: 0 },
      { key: "2026-12", tokens: 7 },
      { key: "2027-01", tokens: 0 },
    ]);
    expect(fillMonths(rows, "junk", "2027-01")).toEqual(rows);
  });

  it("counts months in the workspace's time zone, as the API does", () => {
    // 04:00 UTC on 1 December is still 30 November in Los Angeles, and already 1 December in Tokyo at 23:00 UTC.
    const turn = new Date(Date.UTC(2026, 11, 1, 4));
    expect(monthsBack(1, turn, "America/Los_Angeles")).toBe("2026-11");
    expect(monthsBack(1, turn, "UTC")).toBe("2026-12");
    expect(monthsBack(1, new Date(Date.UTC(2026, 10, 30, 23)), "Asia/Tokyo")).toBe("2026-12");
    expect(monthsBack(3, new Date(Date.UTC(2027, 0, 1, 3)), "America/New_York")).toBe("2026-10");
    expect(monthsBack(1, turn, "Not/AZone")).toBe("2026-12");
  });

  it("reads a typed limit: empty is no limit, junk is invalid", () => {
    expect(parseLimit("")).toBeNull();
    expect(parseLimit("1,000,000")).toBe(1_000_000);
    expect(parseLimit("0")).toBe(0);
    expect(parseLimit("-1")).toBeUndefined();
    expect(parseLimit("1.5")).toBeUndefined();
    expect(parseLimit("12.50", true)).toBe(12.5);
    expect(parseLimit("12.505", true)).toBeUndefined();
  });
});
