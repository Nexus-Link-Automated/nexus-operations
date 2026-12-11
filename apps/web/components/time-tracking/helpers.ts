/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { EUserPermissions } from "@plane/constants";
import { TimeLogServiceError } from "@plane/services";
import type { TWorkLog, TWorkLogEntry, TWorkLogRange, TWorkLogReport } from "@plane/types";
// hooks
import { useUserPermissions } from "@/hooks/store/user";
// local imports
import { toDecimalHours } from "./duration";

type TTranslate = (key: string, params?: Record<string, unknown>) => string;

export type TTimeAccess = {
  /** A project member or admin: logs time. Guests read only (the API answers 403 to their writes). */
  canLog: boolean;
  /** A project admin, or a workspace admin who is in the project: changes anyone's log. */
  isAdmin: boolean;
};

/**
 * What the work log endpoints allow this user, decided as the API decides it: the user's own project role (a
 * workspace admin who is a guest in the project stays a guest), and `is_project_or_workspace_admin` for changing
 * someone else's log.
 */
export const useTimeAccess = (workspaceSlug: string, projectId: string): TTimeAccess => {
  const { workspaceProjectsPermissions, getWorkspaceRoleByWorkspaceSlug } = useUserPermissions();
  const projectRole = Number(workspaceProjectsPermissions?.[workspaceSlug]?.[projectId] ?? 0);
  const workspaceRole = Number(getWorkspaceRoleByWorkspaceSlug(workspaceSlug) ?? 0);
  return {
    canLog: projectRole >= EUserPermissions.MEMBER,
    isAdmin: projectRole === EUserPermissions.ADMIN || (projectRole > 0 && workspaceRole === EUserPermissions.ADMIN),
  };
};

/** May `userId` change or remove this log? Its author may, and so may an admin. */
export const canChangeLog = (log: Pick<TWorkLog, "logged_by">, userId: string | undefined, access: TTimeAccess) =>
  access.canLog && (access.isAdmin || (!!userId && log.logged_by === userId));

/** The API's refusal in words: its field error or message, then a generic one. */
export const timeLogErrorMessage = (t: TTranslate, error: unknown): string => {
  if (error instanceof TimeLogServiceError) {
    if (error.status === 403) return t("time_logs.errors.forbidden");
    const fieldError = Object.values(error.fieldErrors)[0]?.[0];
    if (fieldError) return fieldError;
    if (error.message && error.status !== 0 && error.status < 500) return error.message;
  }
  return t("time_logs.errors.generic");
};

// ------------------------------------------------------------------ days

const pad = (value: number) => String(value).padStart(2, "0");

/** A local calendar day as YYYY-MM-DD (not the UTC one `toISOString` gives). */
export const toISODate = (date: Date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

/** YYYY-MM-DD as a local date at midnight. */
export const fromISODate = (value: string) => {
  const [year, month, day] = value.split("-").map(Number);
  return new Date(year, (month ?? 1) - 1, day ?? 1);
};

const addDays = (date: Date, days: number) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);

export const TIME_RANGE_PRESETS = ["this_week", "last_week", "last_7_days", "this_month", "last_month"] as const;
export type TTimeRangePreset = (typeof TIME_RANGE_PRESETS)[number];

/** The days a preset covers, counted from `today`. Weeks start on Monday. */
export function presetRange(preset: TTimeRangePreset, today: Date = new Date()): Required<TWorkLogRange> {
  const monday = addDays(today, -((today.getDay() + 6) % 7));
  switch (preset) {
    case "this_week":
      return { date_from: toISODate(monday), date_to: toISODate(addDays(monday, 6)) };
    case "last_week":
      return { date_from: toISODate(addDays(monday, -7)), date_to: toISODate(addDays(monday, -1)) };
    case "this_month":
      return {
        date_from: toISODate(new Date(today.getFullYear(), today.getMonth(), 1)),
        date_to: toISODate(new Date(today.getFullYear(), today.getMonth() + 1, 0)),
      };
    case "last_month":
      return {
        date_from: toISODate(new Date(today.getFullYear(), today.getMonth() - 1, 1)),
        date_to: toISODate(new Date(today.getFullYear(), today.getMonth(), 0)),
      };
    case "last_7_days":
    default:
      return { date_from: toISODate(addDays(today, -6)), date_to: toISODate(today) };
  }
}

/** The longest range the API reports on. */
export const MAX_RANGE_DAYS = 366;

/** Why a custom range cannot be asked for (a translation key), or null when it can. */
export function rangeProblem(range: TWorkLogRange): string | null {
  if (!range.date_from || !range.date_to) return "time_logs.range.incomplete";
  if (range.date_from > range.date_to) return "time_logs.range.reversed";
  const days = Math.round((fromISODate(range.date_to).getTime() - fromISODate(range.date_from).getTime()) / 864e5);
  if (days + 1 > MAX_RANGE_DAYS) return "time_logs.range.too_long";
  return null;
}

export type TDayGroup = { day: string; total: number; entries: TWorkLogEntry[] };

/** Entries grouped by the day they are for, newest day first, each with its total. */
export function groupByDay(entries: TWorkLogEntry[]): TDayGroup[] {
  const groups = new Map<string, TDayGroup>();
  for (const entry of entries) {
    const group = groups.get(entry.logged_on) ?? { day: entry.logged_on, total: 0, entries: [] };
    group.total += entry.duration;
    group.entries.push(entry);
    groups.set(entry.logged_on, group);
  }
  // oxlint-disable-next-line unicorn/no-array-sort -- sorts a fresh copy; the web app's TS lib (ES2022) has no toSorted
  return [...groups.values()].sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : 0));
}

// ------------------------------------------------------------------ CSV

/** A CSV cell: quoted when needed, and never read as a formula by a spreadsheet. */
export function csvCell(value: string | number | null | undefined): string {
  let text = value === null || value === undefined ? "" : String(value);
  if (typeof value === "string" && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export const CSV_HEADER = ["Date", "Member", "Work item", "Title", "Minutes", "Hours", "Note"];

/** One row per entry, in the order given, with a header row; `memberName` names a member id. */
export function reportCsv(entries: TWorkLogEntry[], memberName: (memberId: string | null) => string): string {
  const rows = [CSV_HEADER.map(csvCell).join(",")];
  for (const entry of entries) {
    rows.push(
      [
        entry.logged_on,
        memberName(entry.logged_by),
        `${entry.work_item.project_identifier}-${entry.work_item.sequence_id}`,
        entry.work_item.name,
        entry.duration,
        toDecimalHours(entry.duration),
        entry.description,
      ]
        .map(csvCell)
        .join(",")
    );
  }
  return `${rows.join("\r\n")}\r\n`;
}

/** The file name a report's CSV is saved as. */
export const reportCsvName = (projectIdentifier: string, report: Pick<TWorkLogReport, "date_from" | "date_to">) =>
  `time-${projectIdentifier.toLowerCase()}-${report.date_from}-to-${report.date_to}.csv`;

/** Hands the browser a CSV file to save. */
export function downloadCsv(fileName: string, csv: string) {
  const blob = new Blob(["﻿", csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}
