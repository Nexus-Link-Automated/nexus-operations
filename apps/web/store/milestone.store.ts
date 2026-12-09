/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { action, makeObservable, observable, runInAction } from "mobx";
import { MilestoneService } from "@plane/services";
import type { TMilestone, TMilestonePayload, TPlanningWorkItem } from "@plane/types";

/** The REST calls the store makes. `MilestoneService` in the app; a fake in tests. */
export type TMilestoneStoreService = Pick<
  MilestoneService,
  "list" | "retrieve" | "create" | "update" | "remove" | "listWorkItems" | "addWorkItems" | "removeWorkItems"
>;

export interface IMilestoneStore {
  /** Milestone id → the milestone. */
  milestoneMap: Record<string, TMilestone>;
  /** Project id → its milestone ids, newest first. */
  milestoneIdsMap: Record<string, string[]>;
  /** Milestone id → its work items the user can view. */
  workItemsMap: Record<string, TPlanningWorkItem[]>;
  /** Work item id → the id of the milestone holding it, or null when none does. */
  workItemMilestoneMap: Record<string, string | null>;

  getMilestone: (milestoneId: string | null | undefined) => TMilestone | undefined;
  getProjectMilestones: (projectId: string | null | undefined) => TMilestone[] | undefined;

  fetchMilestones: (workspaceSlug: string, projectId: string) => Promise<TMilestone[]>;
  fetchMilestone: (workspaceSlug: string, projectId: string, milestoneId: string) => Promise<TMilestone>;
  createMilestone: (workspaceSlug: string, projectId: string, data: TMilestonePayload) => Promise<TMilestone>;
  updateMilestone: (
    workspaceSlug: string,
    projectId: string,
    milestoneId: string,
    data: TMilestonePayload
  ) => Promise<TMilestone>;
  removeMilestone: (workspaceSlug: string, projectId: string, milestoneId: string) => Promise<void>;

  fetchWorkItems: (workspaceSlug: string, projectId: string, milestoneId: string) => Promise<TPlanningWorkItem[]>;
  /** Adds work items (moving them from any other milestone), then reloads what that changes. */
  addWorkItems: (workspaceSlug: string, projectId: string, milestoneId: string, workItemIds: string[]) => Promise<void>;
  removeWorkItems: (
    workspaceSlug: string,
    projectId: string,
    milestoneId: string,
    workItemIds: string[]
  ) => Promise<void>;

  /** The milestone holding a work item (the work item sidebar). */
  fetchWorkItemMilestone: (workspaceSlug: string, projectId: string, workItemId: string) => Promise<string | null>;
  /** Moves the work item to a milestone, or out of its milestone with null. */
  setWorkItemMilestone: (
    workspaceSlug: string,
    projectId: string,
    workItemId: string,
    milestoneId: string | null
  ) => Promise<void>;
}

/**
 * Milestones per project: the list with progress, each milestone's work items, and the milestone of each work item.
 * Every action throws the API's refusal as a `PlanningServiceError` for the caller to show.
 */
export class MilestoneStore implements IMilestoneStore {
  milestoneMap: Record<string, TMilestone> = {};
  milestoneIdsMap: Record<string, string[]> = {};
  workItemsMap: Record<string, TPlanningWorkItem[]> = {};
  workItemMilestoneMap: Record<string, string | null> = {};

  private service: TMilestoneStoreService;

  constructor(options: { service?: TMilestoneStoreService } = {}) {
    makeObservable<MilestoneStore, "putMilestone">(this, {
      milestoneMap: observable,
      milestoneIdsMap: observable,
      workItemsMap: observable,
      workItemMilestoneMap: observable,
      fetchMilestones: action,
      fetchMilestone: action,
      createMilestone: action,
      updateMilestone: action,
      removeMilestone: action,
      fetchWorkItems: action,
      addWorkItems: action,
      removeWorkItems: action,
      fetchWorkItemMilestone: action,
      setWorkItemMilestone: action,
      putMilestone: action,
    });
    this.service = options.service ?? new MilestoneService();
  }

  getMilestone = (milestoneId: string | null | undefined) => (milestoneId ? this.milestoneMap[milestoneId] : undefined);

  getProjectMilestones = (projectId: string | null | undefined) => {
    const ids = projectId ? this.milestoneIdsMap[projectId] : undefined;
    return ids?.map((id) => this.milestoneMap[id]).filter((milestone): milestone is TMilestone => !!milestone);
  };

  private putMilestone(milestone: TMilestone, where: "start" | "end" = "end") {
    this.milestoneMap[milestone.id] = milestone;
    const ids = this.milestoneIdsMap[milestone.project];
    if (ids && !ids.includes(milestone.id))
      this.milestoneIdsMap[milestone.project] = where === "start" ? [milestone.id, ...ids] : [...ids, milestone.id];
  }

  fetchMilestones = async (workspaceSlug: string, projectId: string) => {
    const milestones = await this.service.list(workspaceSlug, projectId);
    runInAction(() => {
      for (const milestone of milestones) this.milestoneMap[milestone.id] = milestone;
      this.milestoneIdsMap[projectId] = milestones.map((milestone) => milestone.id);
    });
    return milestones;
  };

  fetchMilestone = async (workspaceSlug: string, projectId: string, milestoneId: string) => {
    const milestone = await this.service.retrieve(workspaceSlug, projectId, milestoneId);
    runInAction(() => this.putMilestone(milestone));
    return milestone;
  };

  createMilestone = async (workspaceSlug: string, projectId: string, data: TMilestonePayload) => {
    const milestone = await this.service.create(workspaceSlug, projectId, data);
    runInAction(() => this.putMilestone(milestone, "start"));
    return milestone;
  };

  updateMilestone = async (workspaceSlug: string, projectId: string, milestoneId: string, data: TMilestonePayload) => {
    const milestone = await this.service.update(workspaceSlug, projectId, milestoneId, data);
    runInAction(() => this.putMilestone(milestone));
    return milestone;
  };

  removeMilestone = async (workspaceSlug: string, projectId: string, milestoneId: string) => {
    await this.service.remove(workspaceSlug, projectId, milestoneId);
    runInAction(() => {
      delete this.milestoneMap[milestoneId];
      delete this.workItemsMap[milestoneId];
      const ids = this.milestoneIdsMap[projectId];
      if (ids) this.milestoneIdsMap[projectId] = ids.filter((id) => id !== milestoneId);
      for (const [workItemId, held] of Object.entries(this.workItemMilestoneMap)) {
        if (held === milestoneId) this.workItemMilestoneMap[workItemId] = null;
      }
    });
  };

  fetchWorkItems = async (workspaceSlug: string, projectId: string, milestoneId: string) => {
    const workItems = await this.service.listWorkItems(workspaceSlug, projectId, milestoneId);
    runInAction(() => (this.workItemsMap[milestoneId] = workItems));
    return workItems;
  };

  /** Reloads the milestones whose work items or progress a link change touched. */
  private refresh = async (workspaceSlug: string, projectId: string, milestoneIds: string[]) => {
    const refreshes: Promise<unknown>[] = [];
    for (const milestoneId of new Set(milestoneIds)) {
      refreshes.push(this.fetchMilestone(workspaceSlug, projectId, milestoneId));
      if (this.workItemsMap[milestoneId]) refreshes.push(this.fetchWorkItems(workspaceSlug, projectId, milestoneId));
    }
    await Promise.all(refreshes);
  };

  addWorkItems = async (workspaceSlug: string, projectId: string, milestoneId: string, workItemIds: string[]) => {
    // Adding moves a work item out of its old milestone: that one changes too.
    const previous = workItemIds
      .map((id) => this.workItemMilestoneMap[id])
      .filter((id): id is string => !!id && id !== milestoneId);
    await this.service.addWorkItems(workspaceSlug, projectId, milestoneId, workItemIds);
    runInAction(() => {
      for (const workItemId of workItemIds) this.workItemMilestoneMap[workItemId] = milestoneId;
      for (const [otherId, items] of Object.entries(this.workItemsMap)) {
        if (otherId !== milestoneId && items.some((item) => workItemIds.includes(item.id)))
          this.workItemsMap[otherId] = items.filter((item) => !workItemIds.includes(item.id));
      }
    });
    await this.refresh(workspaceSlug, projectId, [milestoneId, ...previous]);
  };

  removeWorkItems = async (workspaceSlug: string, projectId: string, milestoneId: string, workItemIds: string[]) => {
    await this.service.removeWorkItems(workspaceSlug, projectId, milestoneId, workItemIds);
    runInAction(() => {
      const items = this.workItemsMap[milestoneId];
      if (items) this.workItemsMap[milestoneId] = items.filter((item) => !workItemIds.includes(item.id));
      for (const workItemId of workItemIds) {
        if (this.workItemMilestoneMap[workItemId] === milestoneId) this.workItemMilestoneMap[workItemId] = null;
      }
    });
    await this.refresh(workspaceSlug, projectId, [milestoneId]);
  };

  fetchWorkItemMilestone = async (workspaceSlug: string, projectId: string, workItemId: string) => {
    const milestones = await this.service.list(workspaceSlug, projectId, workItemId);
    const held = milestones[0]?.id ?? null;
    runInAction(() => {
      for (const milestone of milestones) this.milestoneMap[milestone.id] = milestone;
      this.workItemMilestoneMap[workItemId] = held;
    });
    return held;
  };

  setWorkItemMilestone = async (
    workspaceSlug: string,
    projectId: string,
    workItemId: string,
    milestoneId: string | null
  ) => {
    const current = this.workItemMilestoneMap[workItemId] ?? null;
    if (current === milestoneId) return;
    if (milestoneId) await this.addWorkItems(workspaceSlug, projectId, milestoneId, [workItemId]);
    else if (current) await this.removeWorkItems(workspaceSlug, projectId, current, [workItemId]);
  };
}
