/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { describe, expect, it } from "vitest";
import {
  MAX_SERIES,
  OTHER_KEY,
  colourSeries,
  formatMinutes,
  formatRate,
  formatSeconds,
  formatValue,
  formatWeek,
  isDarkTheme,
  isEmpty,
  singleProject,
  toChartRows,
} from "./helpers";
import { DASHBOARD_PALETTE, OTHER_COLOUR, seriesColour } from "./palette";
import { makeData } from "./test-utils";

const s = (key: string | null, label: string, values: number[]) => ({ key, label, values });

describe("dashboard helpers", () => {
  it("treats Plane's dark and dark-contrast themes as dark", () => {
    expect(isDarkTheme("dark")).toBe(true);
    expect(isDarkTheme("dark-contrast")).toBe(true);
    expect(isDarkTheme("light")).toBe(false);
    expect(isDarkTheme("light-contrast")).toBe(false);
    expect(isDarkTheme(undefined)).toBe(false);
  });

  it("formats durations, rates and values", () => {
    expect(formatMinutes(0)).toBe("0m");
    expect(formatMinutes(45)).toBe("45m");
    expect(formatMinutes(120)).toBe("2h");
    expect(formatMinutes(135)).toBe("2h 15m");
    expect(formatSeconds(42)).toBe("42s");
    expect(formatSeconds(200)).toBe("3m 20s");
    expect(formatSeconds(600)).toBe("10m");
    expect(formatSeconds(3900)).toBe("1h 5m");
    expect(formatRate(0.6667)).toBe("67%");
    expect(formatRate(null)).toBe("–");
    expect(formatValue("days", 4)).toBe("4 d");
    expect(formatValue("days", 8.25)).toBe("8.3 d");
    expect(formatValue("items", 3)).toBe("3");
    expect(formatValue("minutes", 90)).toBe("1h 30m");
    expect(formatValue("jobs", null)).toBe("–");
  });

  it("shows a week by its Monday as written, whatever the browser's time zone", () => {
    expect(formatWeek("2026-12-28", "en-US")).toBe("Dec 28");
    expect(formatWeek("2027-01-04", "en-US")).toBe("Jan 4");
    expect(formatWeek("not a date")).toBe("not a date");
  });

  it("orders groups by label so totals never repaint them", () => {
    const first = colourSeries([s("b", "Beta", [5]), s("a", "Alpha", [1])], "Other");
    const second = colourSeries([s("a", "Alpha", [9]), s("b", "Beta", [0])], "Other");
    expect(first.map((x) => [x.label, x.slot])).toEqual([
      ["Alpha", 0],
      ["Beta", 1],
    ]);
    expect(second.map((x) => [x.label, x.slot])).toEqual(first.map((x) => [x.label, x.slot]));
  });

  it("gives a fixed set's values their own slot, whichever are present", () => {
    const some = colourSeries([s("cancelled", "Cancelled", [1]), s("finished", "Finished", [9])], "Other", "status");
    expect(some.map((x) => [x.key, x.slot])).toEqual([
      ["finished", 3],
      ["cancelled", 4],
    ]);
    const outcome = colourSeries([s(null, "None", [1]), s("fixed", "Fixed", [1])], "Other", "outcome");
    expect(outcome.map((x) => x.key)).toEqual(["fixed", null]);
  });

  it("folds the smallest groups past eight into Other", () => {
    const many = Array.from({ length: 10 }, (_, i) => s(`k${i}`, `G${i}`, [i, 1]));
    const result = colourSeries(many, "Other");
    expect(result).toHaveLength(MAX_SERIES);
    const other = result[result.length - 1];
    expect(other).toEqual({ key: OTHER_KEY, label: "Other", values: [0 + 1 + 2, 3], slot: -1 });
    expect(result.slice(0, -1).map((x) => x.label)).toEqual(["G3", "G4", "G5", "G6", "G7", "G8", "G9"]);
  });

  it("builds chart rows with one value per series", () => {
    const rows = toChartRows(
      ["2026-12-21", "2026-12-28"],
      [s("a", "Alpha", [1, 2]), s("b", "Beta", [0, 3])],
      (c) => `w${c}`
    );
    expect(rows).toEqual([
      { key: "2026-12-21", name: "w2026-12-21", s0: 1, s1: 0 },
      { key: "2026-12-28", name: "w2026-12-28", s0: 2, s1: 3 },
    ]);
  });

  it("knows when a widget has nothing to show", () => {
    expect(isEmpty(makeData())).toBe(false);
    expect(isEmpty(makeData({ series: [s("a", "A", [0, 0])] }))).toBe(true);
    expect(isEmpty(makeData({ series: [] }))).toBe(true);
    expect(isEmpty(makeData({ rows: [] }))).toBe(true);
    expect(isEmpty(makeData({ series: [], rows: [{ name: "Acme" }] }))).toBe(false);
  });

  it("reads a single project filter", () => {
    expect(singleProject(undefined)).toBe("");
    expect(singleProject(["p"])).toBe("p");
    expect(singleProject(["p", "q"])).toBe("");
  });

  it("has eight distinct colours per theme and a neutral Other", () => {
    for (const palette of [DASHBOARD_PALETTE.light, DASHBOARD_PALETTE.dark]) {
      expect(palette).toHaveLength(8);
      expect(new Set(palette).size).toBe(8);
    }
    expect(seriesColour(0, false)).toBe(DASHBOARD_PALETTE.light[0]);
    expect(seriesColour(2, true)).toBe(DASHBOARD_PALETTE.dark[2]);
    expect(seriesColour(-1, false)).toBe(OTHER_COLOUR.light);
    expect(seriesColour(99, true)).toBe(OTHER_COLOUR.dark);
  });
});
