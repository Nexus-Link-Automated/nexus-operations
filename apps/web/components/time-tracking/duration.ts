/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

/** The longest single log the API accepts: a year, in minutes. */
export const MAX_LOG_MINUTES = 60 * 24 * 365;

const HOURS = /^(h|hr|hrs|hour|hours)$/;
const MINUTES = /^(m|min|mins|minute|minutes)$/;

/**
 * Minutes from what a person types for a duration, or null when it is not one:
 * - "1h 30m", "1h30m", "1 hr 30 min", "2 hours";
 * - "90m", "90 min", or a bare "90" (minutes);
 * - "1.5h" or "1,5h" (decimal hours, rounded to the minute);
 * - "1:30" (hours and minutes).
 * Zero, negative and over-a-year durations are not durations.
 */
export function parseDuration(input: string): number | null {
  const text = input.trim().toLowerCase().replace(/,/g, ".");
  if (!text) return null;

  let minutes: number;
  const clock = /^(\d+):([0-5]\d)$/.exec(text);
  if (clock) {
    minutes = Number(clock[1]) * 60 + Number(clock[2]);
  } else if (/^\d+$/.test(text)) {
    minutes = Number(text);
  } else {
    // Number-unit pairs, each unit at most once, hours before minutes: "1h 30m", "1.5h", "45 min".
    const compact = text.replace(/\s+/g, "");
    const parts = [...compact.matchAll(/(\d+(?:\.\d+)?)([a-z]+)/g)];
    // Anything left over ("1h foo", "abc", "h1") makes it not a duration.
    if (parts.length === 0 || parts.map((part) => part[0]).join("") !== compact) return null;
    let hours: number | null = null;
    let mins: number | null = null;
    for (const [, value, unit] of parts) {
      if (HOURS.test(unit)) {
        if (hours !== null || mins !== null) return null;
        hours = Number(value);
      } else if (MINUTES.test(unit)) {
        if (mins !== null || value.includes(".")) return null;
        mins = Number(value);
      } else {
        return null;
      }
    }
    minutes = Math.round((hours ?? 0) * 60) + (mins ?? 0);
  }

  if (!Number.isFinite(minutes) || minutes <= 0 || minutes > MAX_LOG_MINUTES) return null;
  return minutes;
}

/** "1h 30m", "45m", "2h": minutes as people read them. Zero is "0m". */
export function formatDuration(minutes: number): string {
  const total = Math.max(0, Math.round(minutes));
  const hours = Math.floor(total / 60);
  const rest = total % 60;
  if (hours === 0) return `${rest}m`;
  return rest === 0 ? `${hours}h` : `${hours}h ${rest}m`;
}

/** Hours with two decimals, for a CSV column ("1.50"). */
export function toDecimalHours(minutes: number): string {
  return (minutes / 60).toFixed(2);
}
