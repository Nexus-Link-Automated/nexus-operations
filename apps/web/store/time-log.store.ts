/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { action, makeObservable, observable, runInAction } from "mobx";
import { TimeLogService } from "@plane/services";
import type {
  TMyWorkLogs,
  TWorkLog,
  TWorkLogEntry,
  TWorkLogPayload,
  TWorkLogRange,
  TWorkLogReport,
  TWorkLogReportQuery,
} from "@plane/types";

/** The REST calls the store makes. `TimeLogService` in the app; a fake in tests. */
export type TTimeLogStoreService = Pick<TimeLogService, "list" | "create" | "update" | "remove" | "mine" | "report">;

/** Newest day first, then newest written: the order the API lists a work item's logs in. */
const byDayThenCreated = (a: TWorkLog, b: TWorkLog) =>
  a.logged_on === b.logged_on ? b.created_at.localeCompare(a.created_at) : b.logged_on.localeCompare(a.logged_on);

export interface ITimeLogStore {
  /** Work item id → its logs, newest day first. */
  workItemLogsMap: Record<string, TWorkLog[]>;
  /** Workspace slug → the caller's own time last loaded there. */
  myLogsMap: Record<string, TMyWorkLogs>;
  /** Project id → the report last loaded for it. */
  reportMap: Record<string, TWorkLogReport>;

  getWorkItemLogs: (workItemId: string | null | undefined) => TWorkLog[] | undefined;
  /** Minutes logged on the work item, from the logs loaded. */
  getWorkItemTotal: (workItemId: string | null | undefined) => number;

  fetchWorkItemLogs: (workspaceSlug: string, projectId: string, workItemId: string) => Promise<TWorkLog[]>;
  createLog: (workspaceSlug: string, projectId: string, workItemId: string, data: TWorkLogPayload) => Promise<TWorkLog>;
  updateLog: (
    workspaceSlug: string,
    projectId: string,
    workItemId: string,
    logId: string,
    data: TWorkLogPayload
  ) => Promise<TWorkLog>;
  removeLog: (workspaceSlug: string, projectId: string, workItemId: string, logId: string) => Promise<void>;

  /** Loads the caller's time over `range`. An answer to an older request than the newest is dropped. */
  fetchMyLogs: (workspaceSlug: string, range: TWorkLogRange) => Promise<TMyWorkLogs | undefined>;
  /** Loads a project's report. An answer to an older request than the newest is dropped. */
  fetchReport: (
    workspaceSlug: string,
    projectId: string,
    query: TWorkLogReportQuery
  ) => Promise<TWorkLogReport | undefined>;
  /** Every entry of a project's report, for a CSV export; nothing is stored. */
  fetchReportEntries: (
    workspaceSlug: string,
    projectId: string,
    query: TWorkLogReportQuery
  ) => Promise<{ entries: TWorkLogEntry[]; truncated: boolean; report: TWorkLogReport }>;
}

export class TimeLogStore implements ITimeLogStore {
  workItemLogsMap: Record<string, TWorkLog[]> = {};
  myLogsMap: Record<string, TMyWorkLogs> = {};
  reportMap: Record<string, TWorkLogReport> = {};

  private service: TTimeLogStoreService;
  private myRequest: Record<string, number> = {};
  private reportRequest: Record<string, number> = {};

  constructor({ service }: { service?: TTimeLogStoreService } = {}) {
    makeObservable<TimeLogStore, "setWorkItemLogs">(this, {
      workItemLogsMap: observable,
      myLogsMap: observable,
      reportMap: observable,
      fetchWorkItemLogs: action,
      createLog: action,
      updateLog: action,
      removeLog: action,
      fetchMyLogs: action,
      fetchReport: action,
      setWorkItemLogs: action,
    });
    this.service = service ?? new TimeLogService();
  }

  getWorkItemLogs = (workItemId: string | null | undefined) =>
    workItemId ? this.workItemLogsMap[workItemId] : undefined;

  getWorkItemTotal = (workItemId: string | null | undefined) =>
    (this.getWorkItemLogs(workItemId) ?? []).reduce((total, log) => total + log.duration, 0);

  private setWorkItemLogs(workItemId: string, logs: TWorkLog[]) {
    // oxlint-disable-next-line unicorn/no-array-sort -- sorts a fresh copy; the web app's TS lib (ES2022) has no toSorted
    this.workItemLogsMap[workItemId] = [...logs].sort(byDayThenCreated);
  }

  fetchWorkItemLogs = async (workspaceSlug: string, projectId: string, workItemId: string) => {
    const logs = await this.service.list(workspaceSlug, projectId, workItemId);
    runInAction(() => this.setWorkItemLogs(workItemId, logs));
    return logs;
  };

  createLog = async (workspaceSlug: string, projectId: string, workItemId: string, data: TWorkLogPayload) => {
    const log = await this.service.create(workspaceSlug, projectId, workItemId, data);
    runInAction(() => this.setWorkItemLogs(workItemId, [log, ...(this.workItemLogsMap[workItemId] ?? [])]));
    return log;
  };

  updateLog = async (
    workspaceSlug: string,
    projectId: string,
    workItemId: string,
    logId: string,
    data: TWorkLogPayload
  ) => {
    const log = await this.service.update(workspaceSlug, projectId, workItemId, logId, data);
    runInAction(() =>
      this.setWorkItemLogs(
        workItemId,
        (this.workItemLogsMap[workItemId] ?? []).map((existing) => (existing.id === logId ? log : existing))
      )
    );
    return log;
  };

  removeLog = async (workspaceSlug: string, projectId: string, workItemId: string, logId: string) => {
    await this.service.remove(workspaceSlug, projectId, workItemId, logId);
    runInAction(() =>
      this.setWorkItemLogs(
        workItemId,
        (this.workItemLogsMap[workItemId] ?? []).filter((existing) => existing.id !== logId)
      )
    );
  };

  fetchMyLogs = async (workspaceSlug: string, range: TWorkLogRange) => {
    const request = (this.myRequest[workspaceSlug] ?? 0) + 1;
    this.myRequest[workspaceSlug] = request;
    const mine = await this.service.mine(workspaceSlug, range);
    if (this.myRequest[workspaceSlug] !== request) return undefined;
    runInAction(() => {
      this.myLogsMap[workspaceSlug] = mine;
    });
    return mine;
  };

  fetchReport = async (workspaceSlug: string, projectId: string, query: TWorkLogReportQuery) => {
    const request = (this.reportRequest[projectId] ?? 0) + 1;
    this.reportRequest[projectId] = request;
    const report = await this.service.report(workspaceSlug, projectId, { ...query, include_entries: false });
    if (this.reportRequest[projectId] !== request) return undefined;
    runInAction(() => {
      this.reportMap[projectId] = report;
    });
    return report;
  };

  fetchReportEntries = async (workspaceSlug: string, projectId: string, query: TWorkLogReportQuery) => {
    const report = await this.service.report(workspaceSlug, projectId, { ...query, include_entries: true });
    return { entries: report.entries ?? [], truncated: !!report.truncated, report };
  };
}
