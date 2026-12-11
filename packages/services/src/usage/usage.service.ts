/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { API_BASE_URL } from "@plane/constants";
import type {
  TCodingJobUsage,
  TMyUsage,
  TUsageCap,
  TUsageCapInput,
  TUsagePrice,
  TUsagePriceInput,
  TUsagePriceList,
  TUsageQuery,
  TUsageRecord,
  TUsageSummary,
} from "@plane/types";
import { APIService } from "../api.service";
import { toCodingError } from "../coding/coding-job.service";

type TPaginated<T> = { results: T[]; next_cursor?: string; next_page_results?: boolean };

/** Drops unset query values, so the API's defaults apply. */
function query(params: TUsageQuery | undefined): Record<string, string> | undefined {
  const entries = Object.entries(params ?? {}).filter(([, value]) => value !== undefined && value !== "");
  return entries.length ? (Object.fromEntries(entries) as Record<string, string>) : undefined;
}

/**
 * Usage of coding jobs and agent turns in one workspace, through the web app's session routes (the same paths as
 * `/api/v1/`). Members get their own (`me`, `records`); workspace admins also the workspace's (`summary`) and
 * the caps. Every failure is thrown as a `CodingJobServiceError` (a start over a cap is `USAGE_CAP_REACHED`).
 */
export class UsageService extends APIService {
  constructor(BASE_URL?: string) {
    super(BASE_URL || API_BASE_URL);
  }

  private usagePath(workspaceSlug: string) {
    return `/api/workspaces/${workspaceSlug}/usage/`;
  }

  private async read<T>(path: string, params?: Record<string, string>): Promise<T> {
    return this.get(path, params ? { params } : undefined)
      .then((response) => response?.data as T)
      .catch((error) => {
        throw toCodingError(error);
      });
  }

  /** The workspace's usage over a range of months, totalled and grouped. Workspace admins. */
  async summary(workspaceSlug: string, params?: TUsageQuery): Promise<TUsageSummary> {
    return this.read(`${this.usagePath(workspaceSlug)}summary/`, query(params));
  }

  /** The caller's own usage (by month over the last 6 months unless asked otherwise) and the caps that apply. */
  async mine(workspaceSlug: string, params?: TUsageQuery): Promise<TMyUsage> {
    return this.read(`${this.usagePath(workspaceSlug)}me/`, query(params));
  }

  /** Records, newest first: everyone's for an admin, the caller's own otherwise. */
  async records(
    workspaceSlug: string,
    params?: TUsageQuery & { cursor?: string; per_page?: string }
  ): Promise<TPaginated<TUsageRecord>> {
    return this.read(`${this.usagePath(workspaceSlug)}records/`, query(params as TUsageQuery));
  }

  async listCaps(workspaceSlug: string): Promise<TUsageCap[]> {
    return this.read<TUsageCap[]>(`${this.usagePath(workspaceSlug)}caps/`).then((caps) => caps ?? []);
  }

  /** Sets the cap for its scope and member, replacing the one there was. Workspace admins. */
  async setCap(workspaceSlug: string, data: TUsageCapInput): Promise<TUsageCap> {
    return this.post(`${this.usagePath(workspaceSlug)}caps/`, data)
      .then((response) => response?.data)
      .catch((error) => {
        throw toCodingError(error);
      });
  }

  async removeCap(workspaceSlug: string, capId: string): Promise<void> {
    return this.delete(`${this.usagePath(workspaceSlug)}caps/${capId}/`)
      .then(() => undefined)
      .catch((error) => {
        throw toCodingError(error);
      });
  }

  /** One coding job's usage: the person who started it and workspace admins (403 for anyone else). */
  async jobUsage(
    workspaceSlug: string,
    projectId: string,
    workItemId: string,
    jobId: string
  ): Promise<TCodingJobUsage> {
    return this.read(
      `/api/workspaces/${workspaceSlug}/projects/${projectId}/work-items/${workItemId}/coding-jobs/${jobId}/usage/`
    );
  }
}

/** God mode's price table (instance admins). Empty until an admin sets a price; a model without one has no cost. */
export class UsagePriceService extends APIService {
  constructor(BASE_URL?: string) {
    super(BASE_URL || API_BASE_URL);
  }

  async list(): Promise<TUsagePriceList> {
    return this.get("/api/instances/usage-prices/")
      .then((response) => response?.data)
      .catch((error) => {
        throw toCodingError(error);
      });
  }

  async create(data: TUsagePriceInput): Promise<TUsagePrice> {
    return this.post("/api/instances/usage-prices/", data)
      .then((response) => response?.data)
      .catch((error) => {
        throw toCodingError(error);
      });
  }

  async update(priceId: string, data: Partial<TUsagePriceInput>): Promise<TUsagePrice> {
    return this.patch(`/api/instances/usage-prices/${priceId}/`, data)
      .then((response) => response?.data)
      .catch((error) => {
        throw toCodingError(error);
      });
  }

  async remove(priceId: string): Promise<void> {
    return this.delete(`/api/instances/usage-prices/${priceId}/`)
      .then(() => undefined)
      .catch((error) => {
        throw toCodingError(error);
      });
  }
}
