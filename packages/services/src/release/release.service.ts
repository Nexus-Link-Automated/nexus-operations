/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { API_BASE_URL } from "@plane/constants";
import type {
  TInitiative,
  TInitiativePayload,
  TInitiativeProject,
  TMilestone,
  TMilestonePayload,
  TPlanningErrorCode,
  TPlanningPage,
  TPlanningWorkItem,
  TRelease,
  TReleaseChangelog,
  TReleaseChangelogDraft,
  TReleaseChangelogPayload,
  TReleaseLabel,
  TReleaseLabelPayload,
  TReleasePayload,
  TReleaseTag,
  TReleaseTagPayload,
} from "@plane/types";
import { APIService } from "../api.service";

/** A refused or failed release, milestone or initiative request. `code` is the API's refusal code when it sent one. */
export class PlanningServiceError extends Error {
  readonly status: number;
  readonly code: TPlanningErrorCode | string | null;
  readonly data: unknown;

  constructor(status: number, data: unknown) {
    const body = (data as { error?: unknown; detail?: unknown; code?: unknown } | undefined) ?? {};
    const message = typeof body.error === "string" ? body.error : typeof body.detail === "string" ? body.detail : "";
    super(message || fieldErrors(data) || `Request failed (${status || "network error"})`);
    this.name = "PlanningServiceError";
    this.status = status;
    this.code = typeof body.code === "string" ? body.code : null;
    this.data = data;
  }
}

/** A serializer's field errors (`{"name": ["..."]}`) as one line. */
const fieldErrors = (data: unknown): string => {
  if (!data || typeof data !== "object" || Array.isArray(data)) return "";
  return Object.values(data as Record<string, unknown>)
    .flatMap((value) => (Array.isArray(value) ? value : [value]))
    .filter((value): value is string => typeof value === "string")
    .join(" ");
};

const toPlanningError = (error: unknown): PlanningServiceError => {
  const response = (error as { response?: { status?: number; data?: unknown } } | undefined)?.response;
  return new PlanningServiceError(response?.status ?? 0, response?.data);
};

/** The API's largest page; every list the screens show whole is read page by page at this size. */
export const PLANNING_PAGE_SIZE = 100;

/** The milestone API names a work item link's work item `issue`; the screens read it as a work item. */
type TMilestoneWorkItemRow = Omit<TPlanningWorkItem, "id"> & { id: string; issue: string };

/** The calls every planning service shares: one error type, and lists read whole. */
abstract class PlanningBaseService extends APIService {
  constructor(BASE_URL?: string) {
    super(BASE_URL || API_BASE_URL);
  }

  protected base(workspaceSlug: string) {
    return `/api/workspaces/${workspaceSlug}`;
  }

  protected async call<T>(request: Promise<{ data?: unknown } | undefined>): Promise<T> {
    try {
      const response = await request;
      return response?.data as T;
    } catch (error) {
      throw toPlanningError(error);
    }
  }

  /** Every page of a paginated list, in order. */
  protected async all<T>(url: string, params: Record<string, string> = {}): Promise<T[]> {
    const rows: T[] = [];
    for (let page = 0; ; page++) {
      // Each page's cursor depends on the one before: the pages are read in turn.
      // oxlint-disable-next-line no-await-in-loop
      const data = await this.call<TPlanningPage<T>>(
        this.get(url, {
          params: { ...params, per_page: PLANNING_PAGE_SIZE, cursor: `${PLANNING_PAGE_SIZE}:${page}:0` },
        })
      );
      rows.push(...(data?.results ?? []));
      if (!data?.next_page_results) return rows;
    }
  }
}

/**
 * Releases, their labels, tags, changelog and work items, through the web app's session routes (the same paths as
 * `/api/v1/`). Workspace members and admins change them, guests read; deleting a release takes its creator or a
 * workspace admin. Every failure is thrown as a `PlanningServiceError`.
 */
export class ReleaseService extends PlanningBaseService {
  private releasePath(workspaceSlug: string, releaseId: string) {
    return `${this.base(workspaceSlug)}/releases/${releaseId}/`;
  }

  /** Every release, newest first; with `workItemId`, only the ones holding that work item. */
  async list(workspaceSlug: string, workItemId?: string): Promise<TRelease[]> {
    return this.all<TRelease>(`${this.base(workspaceSlug)}/releases/`, workItemId ? { work_item_id: workItemId } : {});
  }

  async retrieve(workspaceSlug: string, releaseId: string): Promise<TRelease> {
    return this.call<TRelease>(this.get(this.releasePath(workspaceSlug, releaseId)));
  }

  async create(workspaceSlug: string, data: TReleasePayload): Promise<TRelease> {
    return this.call<TRelease>(this.post(`${this.base(workspaceSlug)}/releases/`, data));
  }

  async update(workspaceSlug: string, releaseId: string, data: TReleasePayload): Promise<TRelease> {
    return this.call<TRelease>(this.patch(this.releasePath(workspaceSlug, releaseId), data));
  }

  async remove(workspaceSlug: string, releaseId: string): Promise<void> {
    await this.call(this.delete(this.releasePath(workspaceSlug, releaseId)));
  }

  // ------------------------------------------------------------------ changelog

  async getChangelog(workspaceSlug: string, releaseId: string): Promise<TReleaseChangelog> {
    return this.call<TReleaseChangelog>(this.get(`${this.releasePath(workspaceSlug, releaseId)}changelog/`));
  }

  async updateChangelog(
    workspaceSlug: string,
    releaseId: string,
    data: TReleaseChangelogPayload
  ): Promise<TReleaseChangelog> {
    return this.call<TReleaseChangelog>(this.patch(`${this.releasePath(workspaceSlug, releaseId)}changelog/`, data));
  }

  /** A changelog drafted from the release's work items; with `save`, it also replaces the stored one. */
  async generateChangelog(workspaceSlug: string, releaseId: string, save = false): Promise<TReleaseChangelogDraft> {
    return this.call<TReleaseChangelogDraft>(
      this.post(`${this.releasePath(workspaceSlug, releaseId)}changelog/generate/`, { save })
    );
  }

  // ------------------------------------------------------------------ work items

  async listWorkItems(workspaceSlug: string, releaseId: string): Promise<TPlanningWorkItem[]> {
    return this.all<TPlanningWorkItem>(`${this.releasePath(workspaceSlug, releaseId)}work-items/`);
  }

  async addWorkItems(workspaceSlug: string, releaseId: string, workItemIds: string[]): Promise<void> {
    await this.call(
      this.post(`${this.releasePath(workspaceSlug, releaseId)}work-items/`, { work_item_ids: workItemIds })
    );
  }

  async removeWorkItems(workspaceSlug: string, releaseId: string, workItemIds: string[]): Promise<void> {
    await this.call(
      this.delete(`${this.releasePath(workspaceSlug, releaseId)}work-items/`, { work_item_ids: workItemIds })
    );
  }

  // ------------------------------------------------------------------ labels on a release

  async attachLabels(workspaceSlug: string, releaseId: string, labelIds: string[]): Promise<void> {
    await this.call(this.post(`${this.releasePath(workspaceSlug, releaseId)}labels/`, { label_ids: labelIds }));
  }

  async detachLabels(workspaceSlug: string, releaseId: string, labelIds: string[]): Promise<void> {
    await this.call(this.delete(`${this.releasePath(workspaceSlug, releaseId)}labels/`, { label_ids: labelIds }));
  }

  // ------------------------------------------------------------------ the label palette and tags

  async listLabels(workspaceSlug: string): Promise<TReleaseLabel[]> {
    return this.all<TReleaseLabel>(`${this.base(workspaceSlug)}/releases/labels/`);
  }

  async createLabel(workspaceSlug: string, data: TReleaseLabelPayload): Promise<TReleaseLabel> {
    return this.call<TReleaseLabel>(this.post(`${this.base(workspaceSlug)}/releases/labels/`, data));
  }

  async updateLabel(workspaceSlug: string, labelId: string, data: TReleaseLabelPayload): Promise<TReleaseLabel> {
    return this.call<TReleaseLabel>(this.patch(`${this.base(workspaceSlug)}/releases/labels/${labelId}/`, data));
  }

  async removeLabel(workspaceSlug: string, labelId: string): Promise<void> {
    await this.call(this.delete(`${this.base(workspaceSlug)}/releases/labels/${labelId}/`));
  }

  async listTags(workspaceSlug: string): Promise<TReleaseTag[]> {
    return this.all<TReleaseTag>(`${this.base(workspaceSlug)}/releases/tags/`);
  }

  async createTag(workspaceSlug: string, data: TReleaseTagPayload): Promise<TReleaseTag> {
    return this.call<TReleaseTag>(this.post(`${this.base(workspaceSlug)}/releases/tags/`, data));
  }

  async updateTag(workspaceSlug: string, tagId: string, data: TReleaseTagPayload): Promise<TReleaseTag> {
    return this.call<TReleaseTag>(this.patch(`${this.base(workspaceSlug)}/releases/tags/${tagId}/`, data));
  }

  async removeTag(workspaceSlug: string, tagId: string): Promise<void> {
    await this.call(this.delete(`${this.base(workspaceSlug)}/releases/tags/${tagId}/`));
  }
}

/**
 * A project's milestones and their work items (a work item sits in at most one milestone; adding it to another moves
 * it). Project members and admins change them, project guests read; deleting one takes its creator or a project admin.
 */
export class MilestoneService extends PlanningBaseService {
  private milestonesPath(workspaceSlug: string, projectId: string) {
    return `${this.base(workspaceSlug)}/projects/${projectId}/milestones/`;
  }

  /** Every milestone in the project, newest first; with `workItemId`, only the one holding that work item. */
  async list(workspaceSlug: string, projectId: string, workItemId?: string): Promise<TMilestone[]> {
    return this.all<TMilestone>(
      this.milestonesPath(workspaceSlug, projectId),
      workItemId ? { work_item_id: workItemId } : {}
    );
  }

  async retrieve(workspaceSlug: string, projectId: string, milestoneId: string): Promise<TMilestone> {
    return this.call<TMilestone>(this.get(`${this.milestonesPath(workspaceSlug, projectId)}${milestoneId}/`));
  }

  async create(workspaceSlug: string, projectId: string, data: TMilestonePayload): Promise<TMilestone> {
    return this.call<TMilestone>(this.post(this.milestonesPath(workspaceSlug, projectId), data));
  }

  async update(
    workspaceSlug: string,
    projectId: string,
    milestoneId: string,
    data: TMilestonePayload
  ): Promise<TMilestone> {
    return this.call<TMilestone>(this.patch(`${this.milestonesPath(workspaceSlug, projectId)}${milestoneId}/`, data));
  }

  async remove(workspaceSlug: string, projectId: string, milestoneId: string): Promise<void> {
    await this.call(this.delete(`${this.milestonesPath(workspaceSlug, projectId)}${milestoneId}/`));
  }

  /** The milestone's work items, each with the work item's id as `id`. */
  async listWorkItems(workspaceSlug: string, projectId: string, milestoneId: string): Promise<TPlanningWorkItem[]> {
    const rows = await this.all<TMilestoneWorkItemRow>(
      `${this.milestonesPath(workspaceSlug, projectId)}${milestoneId}/work-items/`
    );
    return rows.map((row) => ({
      id: row.issue,
      name: row.name,
      project_id: projectId,
      project_identifier: row.project_identifier,
      sequence_id: row.sequence_id,
      state_id: row.state_id,
      state_name: row.state_name,
      state_group: row.state_group,
      state_color: row.state_color,
      priority: row.priority,
    }));
  }

  async addWorkItems(workspaceSlug: string, projectId: string, milestoneId: string, workItemIds: string[]) {
    await this.call(
      this.post(`${this.milestonesPath(workspaceSlug, projectId)}${milestoneId}/work-items/`, { issues: workItemIds })
    );
  }

  async removeWorkItems(workspaceSlug: string, projectId: string, milestoneId: string, workItemIds: string[]) {
    await this.call(
      this.delete(`${this.milestonesPath(workspaceSlug, projectId)}${milestoneId}/work-items/`, {
        issues: workItemIds,
      })
    );
  }
}

/** The fields of a linked work item the initiative endpoint sends (plane-sdk's WorkItem, plus its state). */
type TInitiativeWorkItemRow = Omit<TPlanningWorkItem, "project_id" | "state_id"> & {
  project: string;
  state: string | null;
};

/**
 * Workspace initiatives, their projects and work items. Workspace members and admins change them, guests read;
 * deleting one takes its creator or a workspace admin.
 */
export class InitiativeService extends PlanningBaseService {
  private initiativePath(workspaceSlug: string, initiativeId: string) {
    return `${this.base(workspaceSlug)}/initiatives/${initiativeId}/`;
  }

  /** Every initiative, newest first; with `workItemId`, only the ones holding that work item. */
  async list(workspaceSlug: string, workItemId?: string): Promise<TInitiative[]> {
    return this.all<TInitiative>(
      `${this.base(workspaceSlug)}/initiatives/`,
      workItemId ? { work_item_id: workItemId } : {}
    );
  }

  async retrieve(workspaceSlug: string, initiativeId: string): Promise<TInitiative> {
    return this.call<TInitiative>(this.get(this.initiativePath(workspaceSlug, initiativeId)));
  }

  async create(workspaceSlug: string, data: TInitiativePayload): Promise<TInitiative> {
    return this.call<TInitiative>(this.post(`${this.base(workspaceSlug)}/initiatives/`, data));
  }

  async update(workspaceSlug: string, initiativeId: string, data: TInitiativePayload): Promise<TInitiative> {
    return this.call<TInitiative>(this.patch(this.initiativePath(workspaceSlug, initiativeId), data));
  }

  async remove(workspaceSlug: string, initiativeId: string): Promise<void> {
    await this.call(this.delete(this.initiativePath(workspaceSlug, initiativeId)));
  }

  async listProjects(workspaceSlug: string, initiativeId: string): Promise<TInitiativeProject[]> {
    return this.all<TInitiativeProject>(`${this.initiativePath(workspaceSlug, initiativeId)}projects/`);
  }

  async addProjects(workspaceSlug: string, initiativeId: string, projectIds: string[]): Promise<void> {
    await this.call(
      this.post(`${this.initiativePath(workspaceSlug, initiativeId)}projects/`, { project_ids: projectIds })
    );
  }

  async removeProjects(workspaceSlug: string, initiativeId: string, projectIds: string[]): Promise<void> {
    await this.call(
      this.delete(`${this.initiativePath(workspaceSlug, initiativeId)}projects/`, { project_ids: projectIds })
    );
  }

  async listWorkItems(workspaceSlug: string, initiativeId: string): Promise<TPlanningWorkItem[]> {
    const rows = await this.all<TInitiativeWorkItemRow>(
      `${this.initiativePath(workspaceSlug, initiativeId)}work-items/`
    );
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      project_id: row.project,
      project_identifier: row.project_identifier,
      sequence_id: row.sequence_id,
      state_id: row.state,
      state_name: row.state_name,
      state_group: row.state_group,
      state_color: row.state_color,
      priority: row.priority,
    }));
  }

  async addWorkItems(workspaceSlug: string, initiativeId: string, workItemIds: string[]): Promise<void> {
    await this.call(
      this.post(`${this.initiativePath(workspaceSlug, initiativeId)}work-items/`, { work_item_ids: workItemIds })
    );
  }

  async removeWorkItems(workspaceSlug: string, initiativeId: string, workItemIds: string[]): Promise<void> {
    await this.call(
      this.delete(`${this.initiativePath(workspaceSlug, initiativeId)}work-items/`, { work_item_ids: workItemIds })
    );
  }
}
