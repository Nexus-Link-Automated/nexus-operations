/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { describe, expect, it, vi } from "vitest";
import { TimeLogServiceError } from "@plane/services";
import type { TWorkLogEntry } from "@plane/types";

vi.mock("@/hooks/store/user", () => ({ useUserPermissions: () => ({}) }));

// oxlint-disable-next-line import/first -- the module under test must load after the mocks
import {
  canChangeLog,
  csvCell,
  groupByDay,
  presetRange,
  rangeProblem,
  reportCsv,
  reportCsvName,
  timeLogErrorMessage,
  toISODate,
} from "./helpers";

const entry = (id: string, day: string, minutes: number, overrides: Partial<TWorkLogEntry> = {}): TWorkLogEntry => ({
  id,
  description: "",
  duration: minutes,
  logged_on: day,
  logged_by: "u1",
  issue_id: "w1",
  project_id: "p1",
  workspace_id: "ws",
  created_at: "2026-12-01T10:00:00Z",
  updated_at: "2026-12-01T10:00:00Z",
  created_by: "u1",
  updated_by: "u1",
  work_item: { id: "w1", name: "Checkout", sequence_id: 7, project_id: "p1", project_identifier: "NX" },
  ...overrides,
});

const t = (key: string) => key;

describe("presetRange", () => {
  // Wednesday 9 December 2026
  const today = new Date(2026, 11, 9);

  it.each([
    ["this_week", "2026-12-07", "2026-12-13"],
    ["last_week", "2026-11-30", "2026-12-06"],
    ["last_7_days", "2026-12-03", "2026-12-09"],
    ["this_month", "2026-12-01", "2026-12-31"],
    ["last_month", "2026-11-01", "2026-11-30"],
  ] as const)("%s runs from %s to %s", (preset, from, to) => {
    expect(presetRange(preset, today)).toEqual({ date_from: from, date_to: to });
  });

  it("starts the week on Monday, even on a Sunday", () => {
    expect(presetRange("this_week", new Date(2026, 11, 13))).toEqual({
      date_from: "2026-12-07",
      date_to: "2026-12-13",
    });
    expect(presetRange("last_month", new Date(2027, 0, 15))).toEqual({
      date_from: "2026-12-01",
      date_to: "2026-12-31",
    });
  });

  it("uses the local calendar day", () => {
    expect(toISODate(new Date(2026, 0, 5, 23, 59))).toBe("2026-01-05");
  });
});

describe("rangeProblem", () => {
  it("accepts up to a year and explains anything else", () => {
    expect(rangeProblem({ date_from: "2026-01-01", date_to: "2026-12-31" })).toBeNull();
    expect(rangeProblem({ date_from: "2024-01-01", date_to: "2024-12-31" })).toBeNull(); // 366 days
    expect(rangeProblem({ date_from: "2025-01-01", date_to: "2026-01-02" })).toBe("time_logs.range.too_long");
    expect(rangeProblem({ date_from: "2026-02-01", date_to: "2026-01-01" })).toBe("time_logs.range.reversed");
    expect(rangeProblem({ date_from: "", date_to: "2026-01-01" })).toBe("time_logs.range.incomplete");
  });
});

describe("groupByDay", () => {
  it("groups by day, newest first, with each day's total", () => {
    const groups = groupByDay([
      entry("a", "2026-12-08", 30),
      entry("b", "2026-12-09", 60),
      entry("c", "2026-12-08", 15),
    ]);
    expect(groups.map((group) => [group.day, group.total, group.entries.map((row) => row.id)])).toEqual([
      ["2026-12-09", 60, ["b"]],
      ["2026-12-08", 45, ["a", "c"]],
    ]);
    expect(groupByDay([])).toEqual([]);
  });
});

describe("CSV", () => {
  it("quotes and neutralises cells", () => {
    expect(csvCell("plain")).toBe("plain");
    expect(csvCell('say "hi", ok')).toBe('"say ""hi"", ok"');
    expect(csvCell("line\nbreak")).toBe('"line\nbreak"');
    expect(csvCell("=HYPERLINK(1)")).toBe("'=HYPERLINK(1)");
    expect(csvCell("+1")).toBe("'+1");
    expect(csvCell("-2+3")).toBe("'-2+3");
    expect(csvCell("@SUM(A1)")).toBe("'@SUM(A1)");
    expect(csvCell("\t=1")).toBe("'\t=1");
    expect(csvCell("\r=1")).toBe('"\'\r=1"');
    expect(csvCell('=A1&"x"')).toBe('"\'=A1&""x"""');
    expect(csvCell(42)).toBe("42");
    expect(csvCell(null)).toBe("");
  });

  it("writes one row per entry under a header", () => {
    const csv = reportCsv(
      [
        entry("a", "2026-12-09", 90, { description: "pairing, review" }),
        entry("b", "2026-12-08", 20, { logged_by: null }),
      ],
      (id) => (id ? "Dana" : "Former member")
    );
    expect(csv.split("\r\n")).toEqual([
      "Date,Member,Work item,Title,Minutes,Hours,Note",
      '2026-12-09,Dana,NX-7,Checkout,90,1.50,"pairing, review"',
      "2026-12-08,Former member,NX-7,Checkout,20,0.33,",
      "",
    ]);
    expect(reportCsvName("NX", { date_from: "2026-12-01", date_to: "2026-12-07" })).toBe(
      "time-nx-2026-12-01-to-2026-12-07.csv"
    );
  });
});

describe("canChangeLog", () => {
  const member = { canLog: true, isAdmin: false };
  it("lets the author and admins change a log, and guests nothing", () => {
    expect(canChangeLog({ logged_by: "u1" }, "u1", member)).toBe(true);
    expect(canChangeLog({ logged_by: "u2" }, "u1", member)).toBe(false);
    expect(canChangeLog({ logged_by: null }, "u1", member)).toBe(false);
    expect(canChangeLog({ logged_by: "u2" }, "u1", { canLog: true, isAdmin: true })).toBe(true);
    expect(canChangeLog({ logged_by: "u1" }, "u1", { canLog: false, isAdmin: false })).toBe(false);
    expect(canChangeLog({ logged_by: "u1" }, undefined, member)).toBe(false);
  });
});

describe("timeLogErrorMessage", () => {
  it("prefers the field error, then the API message, then a generic one", () => {
    expect(timeLogErrorMessage(t, new TimeLogServiceError(400, { logged_on: ["cannot be in the future."] }))).toBe(
      "cannot be in the future."
    );
    expect(timeLogErrorMessage(t, new TimeLogServiceError(400, { error: "Bad range." }))).toBe("Bad range.");
    expect(timeLogErrorMessage(t, new TimeLogServiceError(403, { error: "nope" }))).toBe("time_logs.errors.forbidden");
    expect(timeLogErrorMessage(t, new TimeLogServiceError(500, "<html>"))).toBe("time_logs.errors.generic");
    expect(timeLogErrorMessage(t, new Error("x"))).toBe("time_logs.errors.generic");
  });
});
