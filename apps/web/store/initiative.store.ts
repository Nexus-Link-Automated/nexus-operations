/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { action, makeObservable, observable, runInAction } from "mobx";
import { InitiativeService } from "@plane/services";
import type { TInitiative, TInitiativePayload, TInitiativeProject, TPlanningWorkItem } from "@plane/types";

/** The REST calls the store makes. `InitiativeService` in the app; a fake in tests. */
export type TInitiativeStoreService = Pick<
  InitiativeService,
  | "list"
  | "retrieve"
  | "create"
  | "update"
  | "remove"
  | "listProjects"
  | "addProjects"
  | "removeProjects"
  | "listWorkItems"
  | "addWorkItems"
  | "removeWorkItems"
>;

export interface IInitiativeStore {
  /** Initiative id → the initiative. */
  initiativeMap: Record<string, TInitiative>;
  /** Workspace slug → its initiative ids, newest first. */
  initiativeIdsMap: Record<string, string[]>;
  /** Initiative id → its projects the user can see, by name. */
  projectsMap: Record<string, TInitiativeProject[]>;
  /** Initiative id → its work items the user can view, newest first. */
  workItemsMap: Record<string, TPlanningWorkItem[]>;
  /** Work item id → the ids of the initiatives holding it. */
  workItemInitiativesMap: Record<string, string[]>;

  getInitiative: (initiativeId: string | null | undefined) => TInitiative | undefined;
  getWorkspaceInitiatives: (workspaceSlug: string | null | undefined) => TInitiative[] | undefined;

  fetchInitiatives: (workspaceSlug: string) => Promise<TInitiative[]>;
  fetchInitiative: (workspaceSlug: string, initiativeId: string) => Promise<TInitiative>;
  createInitiative: (workspaceSlug: string, data: TInitiativePayload) => Promise<TInitiative>;
  updateInitiative: (workspaceSlug: string, initiativeId: string, data: TInitiativePayload) => Promise<TInitiative>;
  removeInitiative: (workspaceSlug: string, initiativeId: string) => Promise<void>;

  fetchProjects: (workspaceSlug: string, initiativeId: string) => Promise<TInitiativeProject[]>;
  addProjects: (workspaceSlug: string, initiativeId: string, projectIds: string[]) => Promise<void>;
  removeProjects: (workspaceSlug: string, initiativeId: string, projectIds: string[]) => Promise<void>;

  fetchWorkItems: (workspaceSlug: string, initiativeId: string) => Promise<TPlanningWorkItem[]>;
  /** Adds work items, then reloads the initiative's items and progress. */
  addWorkItems: (workspaceSlug: string, initiativeId: string, workItemIds: string[]) => Promise<void>;
  removeWorkItems: (workspaceSlug: string, initiativeId: string, workItemIds: string[]) => Promise<void>;

  /** The initiatives holding a work item (the work item sidebar). */
  fetchWorkItemInitiatives: (workspaceSlug: string, workItemId: string) => Promise<string[]>;
  addWorkItemToInitiative: (workspaceSlug: string, workItemId: string, initiativeId: string) => Promise<void>;
  removeWorkItemFromInitiative: (workspaceSlug: string, workItemId: string, initiativeId: string) => Promise<void>;
}

/**
 * Initiatives per workspace: the list with progress, each initiative's projects and work items, and the initiatives of
 * each work item. Every action throws the API's refusal as a `PlanningServiceError` for the caller to show.
 */
export class InitiativeStore implements IInitiativeStore {
  initiativeMap: Record<string, TInitiative> = {};
  initiativeIdsMap: Record<string, string[]> = {};
  projectsMap: Record<string, TInitiativeProject[]> = {};
  workItemsMap: Record<string, TPlanningWorkItem[]> = {};
  workItemInitiativesMap: Record<string, string[]> = {};

  private service: TInitiativeStoreService;

  constructor(options: { service?: TInitiativeStoreService } = {}) {
    makeObservable<InitiativeStore, "putInitiative">(this, {
      initiativeMap: observable,
      initiativeIdsMap: observable,
      projectsMap: observable,
      workItemsMap: observable,
      workItemInitiativesMap: observable,
      fetchInitiatives: action,
      fetchInitiative: action,
      createInitiative: action,
      updateInitiative: action,
      removeInitiative: action,
      fetchProjects: action,
      addProjects: action,
      removeProjects: action,
      fetchWorkItems: action,
      addWorkItems: action,
      removeWorkItems: action,
      fetchWorkItemInitiatives: action,
      addWorkItemToInitiative: action,
      removeWorkItemFromInitiative: action,
      putInitiative: action,
    });
    this.service = options.service ?? new InitiativeService();
  }

  getInitiative = (initiativeId: string | null | undefined) =>
    initiativeId ? this.initiativeMap[initiativeId] : undefined;

  getWorkspaceInitiatives = (workspaceSlug: string | null | undefined) => {
    const ids = workspaceSlug ? this.initiativeIdsMap[workspaceSlug] : undefined;
    return ids?.map((id) => this.initiativeMap[id]).filter((initiative): initiative is TInitiative => !!initiative);
  };

  private putInitiative(workspaceSlug: string, initiative: TInitiative, where: "start" | "end" = "end") {
    this.initiativeMap[initiative.id] = initiative;
    const ids = this.initiativeIdsMap[workspaceSlug];
    if (ids && !ids.includes(initiative.id))
      this.initiativeIdsMap[workspaceSlug] = where === "start" ? [initiative.id, ...ids] : [...ids, initiative.id];
  }

  fetchInitiatives = async (workspaceSlug: string) => {
    const initiatives = await this.service.list(workspaceSlug);
    runInAction(() => {
      for (const initiative of initiatives) this.initiativeMap[initiative.id] = initiative;
      this.initiativeIdsMap[workspaceSlug] = initiatives.map((initiative) => initiative.id);
    });
    return initiatives;
  };

  fetchInitiative = async (workspaceSlug: string, initiativeId: string) => {
    const initiative = await this.service.retrieve(workspaceSlug, initiativeId);
    runInAction(() => this.putInitiative(workspaceSlug, initiative));
    return initiative;
  };

  createInitiative = async (workspaceSlug: string, data: TInitiativePayload) => {
    const initiative = await this.service.create(workspaceSlug, data);
    runInAction(() => this.putInitiative(workspaceSlug, initiative, "start"));
    return initiative;
  };

  updateInitiative = async (workspaceSlug: string, initiativeId: string, data: TInitiativePayload) => {
    const initiative = await this.service.update(workspaceSlug, initiativeId, data);
    runInAction(() => this.putInitiative(workspaceSlug, initiative));
    return initiative;
  };

  removeInitiative = async (workspaceSlug: string, initiativeId: string) => {
    await this.service.remove(workspaceSlug, initiativeId);
    runInAction(() => {
      delete this.initiativeMap[initiativeId];
      delete this.projectsMap[initiativeId];
      delete this.workItemsMap[initiativeId];
      const ids = this.initiativeIdsMap[workspaceSlug];
      if (ids) this.initiativeIdsMap[workspaceSlug] = ids.filter((id) => id !== initiativeId);
      for (const [workItemId, held] of Object.entries(this.workItemInitiativesMap)) {
        if (held.includes(initiativeId))
          this.workItemInitiativesMap[workItemId] = held.filter((id) => id !== initiativeId);
      }
    });
  };

  // ------------------------------------------------------------------ projects

  fetchProjects = async (workspaceSlug: string, initiativeId: string) => {
    const projects = await this.service.listProjects(workspaceSlug, initiativeId);
    runInAction(() => (this.projectsMap[initiativeId] = projects));
    return projects;
  };

  addProjects = async (workspaceSlug: string, initiativeId: string, projectIds: string[]) => {
    await this.service.addProjects(workspaceSlug, initiativeId, projectIds);
    await this.fetchProjects(workspaceSlug, initiativeId);
  };

  removeProjects = async (workspaceSlug: string, initiativeId: string, projectIds: string[]) => {
    await this.service.removeProjects(workspaceSlug, initiativeId, projectIds);
    runInAction(() => {
      const projects = this.projectsMap[initiativeId];
      if (projects) this.projectsMap[initiativeId] = projects.filter((project) => !projectIds.includes(project.id));
    });
  };

  // ------------------------------------------------------------------ work items

  fetchWorkItems = async (workspaceSlug: string, initiativeId: string) => {
    const workItems = await this.service.listWorkItems(workspaceSlug, initiativeId);
    runInAction(() => (this.workItemsMap[initiativeId] = workItems));
    return workItems;
  };

  private refreshAfterLinkChange = async (workspaceSlug: string, initiativeId: string) => {
    const refreshes: Promise<unknown>[] = [this.fetchInitiative(workspaceSlug, initiativeId)];
    if (this.workItemsMap[initiativeId]) refreshes.push(this.fetchWorkItems(workspaceSlug, initiativeId));
    await Promise.all(refreshes);
  };

  addWorkItems = async (workspaceSlug: string, initiativeId: string, workItemIds: string[]) => {
    await this.service.addWorkItems(workspaceSlug, initiativeId, workItemIds);
    runInAction(() => {
      for (const workItemId of workItemIds) {
        const held = this.workItemInitiativesMap[workItemId];
        if (held && !held.includes(initiativeId)) this.workItemInitiativesMap[workItemId] = [...held, initiativeId];
      }
    });
    await this.refreshAfterLinkChange(workspaceSlug, initiativeId);
  };

  removeWorkItems = async (workspaceSlug: string, initiativeId: string, workItemIds: string[]) => {
    await this.service.removeWorkItems(workspaceSlug, initiativeId, workItemIds);
    runInAction(() => {
      const items = this.workItemsMap[initiativeId];
      if (items) this.workItemsMap[initiativeId] = items.filter((item) => !workItemIds.includes(item.id));
      for (const workItemId of workItemIds) {
        const held = this.workItemInitiativesMap[workItemId];
        if (held) this.workItemInitiativesMap[workItemId] = held.filter((id) => id !== initiativeId);
      }
    });
    await this.refreshAfterLinkChange(workspaceSlug, initiativeId);
  };

  fetchWorkItemInitiatives = async (workspaceSlug: string, workItemId: string) => {
    const initiatives = await this.service.list(workspaceSlug, workItemId);
    const ids = initiatives.map((initiative) => initiative.id);
    runInAction(() => {
      for (const initiative of initiatives) this.initiativeMap[initiative.id] = initiative;
      this.workItemInitiativesMap[workItemId] = ids;
    });
    return ids;
  };

  addWorkItemToInitiative = async (workspaceSlug: string, workItemId: string, initiativeId: string) => {
    if (!this.workItemInitiativesMap[workItemId]) runInAction(() => (this.workItemInitiativesMap[workItemId] = []));
    await this.addWorkItems(workspaceSlug, initiativeId, [workItemId]);
  };

  removeWorkItemFromInitiative = async (workspaceSlug: string, workItemId: string, initiativeId: string) => {
    await this.removeWorkItems(workspaceSlug, initiativeId, [workItemId]);
  };
}
