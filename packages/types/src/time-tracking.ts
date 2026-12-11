/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

/** Time logged against a work item (plane.nexus WorkItemWorkLog). `duration` is in minutes. */
export type TWorkLog = {
  id: string;
  description: string;
  duration: number;
  /** The day the work was done, YYYY-MM-DD. */
  logged_on: string;
  /** Null once the person who logged it has been removed. */
  logged_by: string | null;
  issue_id: string;
  project_id: string;
  workspace_id: string;
  created_at: string;
  updated_at: string;
  created_by: string | null;
  updated_by: string | null;
};

/** What a log create or edit sends; an edit sends only what changed. */
export type TWorkLogPayload = {
  duration?: number;
  description?: string;
  logged_on?: string;
};

/** The work item a log was made on, as the reports show it. */
export type TWorkLogWorkItem = {
  id: string;
  name: string;
  sequence_id: number;
  project_id: string;
  project_identifier: string;
};

export type TWorkLogEntry = TWorkLog & { work_item: TWorkLogWorkItem };

/** An inclusive range of days, YYYY-MM-DD. Left out, the API uses the last seven days. */
export type TWorkLogRange = {
  date_from?: string;
  date_to?: string;
};

/** The caller's own time across the workspace (`my-worklogs/`). */
export type TMyWorkLogs = {
  date_from: string;
  date_to: string;
  total_duration: number;
  entry_count: number;
  /** More entries than the API returns at once; the totals still count them all. */
  truncated: boolean;
  results: TWorkLogEntry[];
};

export type TWorkLogMemberTotal = {
  member_id: string | null;
  duration: number;
  entry_count: number;
};

export type TWorkLogWorkItemTotal = {
  work_item: TWorkLogWorkItem;
  duration: number;
  entry_count: number;
  members: { member_id: string | null; duration: number }[];
};

/** A project's time over a range (`worklog-report/`). `entries` only when asked for. */
export type TWorkLogReport = {
  project_id: string;
  date_from: string;
  date_to: string;
  total_duration: number;
  entry_count: number;
  by_member: TWorkLogMemberTotal[];
  by_work_item: TWorkLogWorkItemTotal[];
  entries?: TWorkLogEntry[];
  truncated?: boolean;
};

export type TWorkLogReportQuery = TWorkLogRange & {
  member_id?: string;
  include_entries?: boolean;
};
