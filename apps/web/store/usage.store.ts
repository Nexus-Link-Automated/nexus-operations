/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { action, makeObservable, observable, runInAction } from "mobx";
import { UsageService } from "@plane/services";
import type { TMyUsage, TUsageCap, TUsageCapInput, TUsageQuery, TUsageSummary } from "@plane/types";

/** The REST calls the store makes. `UsageService` in the app; a fake in tests. */
export type TUsageStoreService = Pick<UsageService, "summary" | "mine" | "listCaps" | "setCap" | "removeCap">;

/** One key per workspace and query, so two views of the same workspace keep their own answers. */
export const summaryKey = (workspaceSlug: string, query: TUsageQuery = {}) => {
  const entries: [string, string][] = Object.entries(query)
    .filter((entry): entry is [string, string] => entry[1] !== undefined && entry[1] !== "")
    .map(([key, value]) => [key, String(value)]);
  // oxlint-disable-next-line unicorn/no-array-sort -- sorts a fresh copy; the web app's TS lib (ES2022) has no toSorted
  entries.sort(([left], [right]) => left.localeCompare(right));
  return `${workspaceSlug}|${entries.map(([key, value]) => `${key}=${value}`).join("&")}`;
};

export interface IUsageStore {
  /** `summaryKey(slug, query)` → the workspace's usage for it (workspace admins). */
  summaries: Record<string, TUsageSummary>;
  /** Workspace slug → the caller's own usage and caps. */
  mine: Record<string, TMyUsage>;
  /** Workspace slug → its caps (workspace admins). */
  caps: Record<string, TUsageCap[]>;
  getSummary: (workspaceSlug: string, query?: TUsageQuery) => TUsageSummary | undefined;
  fetchSummary: (workspaceSlug: string, query?: TUsageQuery) => Promise<TUsageSummary>;
  fetchMine: (workspaceSlug: string, query?: TUsageQuery) => Promise<TMyUsage>;
  fetchCaps: (workspaceSlug: string) => Promise<TUsageCap[]>;
  /** Sets the cap for its scope and member (replacing the one there was). */
  setCap: (workspaceSlug: string, data: TUsageCapInput) => Promise<TUsageCap>;
  removeCap: (workspaceSlug: string, capId: string) => Promise<void>;
}

/**
 * Usage and caps of coding jobs and agent turns. Members load only their own (`fetchMine`); the workspace's
 * summaries and caps are for workspace admins, and the API refuses anyone else. Every action throws the API's
 * refusal as a `CodingJobServiceError`.
 */
export class UsageStore implements IUsageStore {
  summaries: Record<string, TUsageSummary> = {};
  mine: Record<string, TMyUsage> = {};
  caps: Record<string, TUsageCap[]> = {};

  private service: TUsageStoreService;

  constructor(options: { service?: TUsageStoreService } = {}) {
    makeObservable(this, {
      summaries: observable,
      mine: observable,
      caps: observable,
      fetchSummary: action,
      fetchMine: action,
      fetchCaps: action,
      setCap: action,
      removeCap: action,
    });
    this.service = options.service ?? new UsageService();
  }

  getSummary = (workspaceSlug: string, query: TUsageQuery = {}) => this.summaries[summaryKey(workspaceSlug, query)];

  fetchSummary = async (workspaceSlug: string, query: TUsageQuery = {}) => {
    const summary = await this.service.summary(workspaceSlug, query);
    runInAction(() => {
      this.summaries[summaryKey(workspaceSlug, query)] = summary;
    });
    return summary;
  };

  fetchMine = async (workspaceSlug: string, query: TUsageQuery = {}) => {
    const mine = await this.service.mine(workspaceSlug, query);
    runInAction(() => {
      this.mine[workspaceSlug] = mine;
    });
    return mine;
  };

  fetchCaps = async (workspaceSlug: string) => {
    const caps = await this.service.listCaps(workspaceSlug);
    runInAction(() => {
      this.caps[workspaceSlug] = caps;
    });
    return caps;
  };

  setCap = async (workspaceSlug: string, data: TUsageCapInput) => {
    const cap = await this.service.setCap(workspaceSlug, data);
    runInAction(() => {
      const caps = this.caps[workspaceSlug] ?? [];
      this.caps[workspaceSlug] = caps.some((existing) => existing.id === cap.id)
        ? caps.map((existing) => (existing.id === cap.id ? cap : existing))
        : [...caps, cap];
    });
    return cap;
  };

  removeCap = async (workspaceSlug: string, capId: string) => {
    await this.service.removeCap(workspaceSlug, capId);
    runInAction(() => {
      this.caps[workspaceSlug] = (this.caps[workspaceSlug] ?? []).filter((cap) => cap.id !== capId);
    });
  };
}
