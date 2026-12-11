/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { describe, expect, it } from "vitest";
import { MAX_LOG_MINUTES, formatDuration, parseDuration, toDecimalHours } from "./duration";

describe("parseDuration", () => {
  it.each([
    ["1h 30m", 90],
    ["1h30m", 90],
    ["1 h 30 m", 90],
    ["1 hr 30 min", 90],
    ["2 hours", 120],
    ["1 hour 5 minutes", 65],
    ["90m", 90],
    ["90 min", 90],
    ["45 mins", 45],
    ["90", 90],
    ["1.5h", 90],
    ["1,5h", 90],
    ["0.25h", 15],
    ["1.33h", 80],
    ["1:30", 90],
    ["0:05", 5],
    ["  2H  ", 120],
    ["8h", 480],
    // Minutes past the hour are added as typed, not refused.
    ["1h 90m", 150],
  ])("reads %j as %i minutes", (input, minutes) => {
    expect(parseDuration(input)).toBe(minutes);
  });

  it.each([
    "",
    "   ",
    "abc",
    "1.5",
    "h",
    "1h foo",
    "1x",
    "30m 1h",
    "1h 1h",
    "1.5m",
    "1:75",
    "-1h",
    "0",
    "0h",
    "0m",
    "1h 30",
    "1d",
    "1,5",
    "0.001h",
    "1e3",
    "+1h",
  ])("refuses %j", (input) => {
    expect(parseDuration(input)).toBeNull();
  });

  it("refuses more than a year, which the API rejects", () => {
    expect(parseDuration(String(MAX_LOG_MINUTES))).toBe(MAX_LOG_MINUTES);
    expect(parseDuration(String(MAX_LOG_MINUTES + 1))).toBeNull();
    expect(parseDuration("9000h")).toBeNull();
  });
});

describe("formatDuration", () => {
  it.each([
    [0, "0m"],
    [5, "5m"],
    [60, "1h"],
    [90, "1h 30m"],
    [125, "2h 5m"],
    [1500, "25h"],
    [-3, "0m"],
    [89.6, "1h 30m"],
  ])("writes %d minutes as %j", (minutes, text) => {
    expect(formatDuration(minutes)).toBe(text);
  });

  it("round-trips what it writes", () => {
    for (const minutes of [1, 59, 60, 61, 90, 600, 1439]) expect(parseDuration(formatDuration(minutes))).toBe(minutes);
  });
});

describe("toDecimalHours", () => {
  it("gives hours with two decimals", () => {
    expect(toDecimalHours(90)).toBe("1.50");
    expect(toDecimalHours(20)).toBe("0.33");
  });
});
