/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { action, makeObservable, observable, runInAction } from "mobx";
import { ReleaseService } from "@plane/services";
import type {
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

/** The REST calls the store makes. `ReleaseService` in the app; a fake in tests. */
export type TReleaseStoreService = Pick<
  ReleaseService,
  | "list"
  | "retrieve"
  | "create"
  | "update"
  | "remove"
  | "getChangelog"
  | "updateChangelog"
  | "generateChangelog"
  | "listWorkItems"
  | "addWorkItems"
  | "removeWorkItems"
  | "attachLabels"
  | "detachLabels"
  | "listLabels"
  | "createLabel"
  | "updateLabel"
  | "removeLabel"
  | "listTags"
  | "createTag"
  | "updateTag"
  | "removeTag"
>;

const upsert = <T extends { id: string }>(rows: T[] | undefined, row: T, where: "start" | "end" = "end") => {
  if (!rows) return [row];
  if (rows.some((existing) => existing.id === row.id))
    return rows.map((existing) => (existing.id === row.id ? row : existing));
  return where === "start" ? [row, ...rows] : [...rows, row];
};

export interface IReleaseStore {
  /** Release id → the release, for every release loaded anywhere. */
  releaseMap: Record<string, TRelease>;
  /** Workspace slug → its release ids, newest first. */
  releaseIdsMap: Record<string, string[]>;
  /** Workspace slug → its release label palette. */
  labelsMap: Record<string, TReleaseLabel[]>;
  /** Workspace slug → its release tags (versions), newest first. */
  tagsMap: Record<string, TReleaseTag[]>;
  /** Release id → its changelog. */
  changelogMap: Record<string, TReleaseChangelog>;
  /** Release id → its work items the user can view, newest first. */
  workItemsMap: Record<string, TPlanningWorkItem[]>;
  /** Work item id → the ids of the releases holding it. */
  workItemReleasesMap: Record<string, string[]>;

  getRelease: (releaseId: string | null | undefined) => TRelease | undefined;
  getWorkspaceReleases: (workspaceSlug: string | null | undefined) => TRelease[] | undefined;

  fetchReleases: (workspaceSlug: string) => Promise<TRelease[]>;
  fetchRelease: (workspaceSlug: string, releaseId: string) => Promise<TRelease>;
  createRelease: (workspaceSlug: string, data: TReleasePayload) => Promise<TRelease>;
  updateRelease: (workspaceSlug: string, releaseId: string, data: TReleasePayload) => Promise<TRelease>;
  removeRelease: (workspaceSlug: string, releaseId: string) => Promise<void>;
  /** Attaches and detaches palette labels so the release carries exactly `labelIds`. */
  setReleaseLabels: (workspaceSlug: string, releaseId: string, labelIds: string[]) => Promise<void>;

  fetchChangelog: (workspaceSlug: string, releaseId: string) => Promise<TReleaseChangelog>;
  updateChangelog: (
    workspaceSlug: string,
    releaseId: string,
    data: TReleaseChangelogPayload
  ) => Promise<TReleaseChangelog>;
  /** Drafts the changelog from the work items; with `save`, the stored changelog is replaced and reloaded. */
  generateChangelog: (workspaceSlug: string, releaseId: string, save?: boolean) => Promise<TReleaseChangelogDraft>;

  fetchWorkItems: (workspaceSlug: string, releaseId: string) => Promise<TPlanningWorkItem[]>;
  /** Adds work items, then reloads the release's items and progress. */
  addWorkItems: (workspaceSlug: string, releaseId: string, workItemIds: string[]) => Promise<void>;
  /** Removes work items, then reloads the release's items and progress. */
  removeWorkItems: (workspaceSlug: string, releaseId: string, workItemIds: string[]) => Promise<void>;

  /** The releases holding a work item (the work item sidebar). */
  fetchWorkItemReleases: (workspaceSlug: string, workItemId: string) => Promise<string[]>;
  addWorkItemToRelease: (workspaceSlug: string, workItemId: string, releaseId: string) => Promise<void>;
  removeWorkItemFromRelease: (workspaceSlug: string, workItemId: string, releaseId: string) => Promise<void>;

  fetchLabels: (workspaceSlug: string) => Promise<TReleaseLabel[]>;
  createLabel: (workspaceSlug: string, data: TReleaseLabelPayload) => Promise<TReleaseLabel>;
  updateLabel: (workspaceSlug: string, labelId: string, data: TReleaseLabelPayload) => Promise<TReleaseLabel>;
  removeLabel: (workspaceSlug: string, labelId: string) => Promise<void>;
  fetchTags: (workspaceSlug: string) => Promise<TReleaseTag[]>;
  createTag: (workspaceSlug: string, data: TReleaseTagPayload) => Promise<TReleaseTag>;
  updateTag: (workspaceSlug: string, tagId: string, data: TReleaseTagPayload) => Promise<TReleaseTag>;
  removeTag: (workspaceSlug: string, tagId: string) => Promise<void>;
}

/**
 * Releases per workspace: the list, each release, its changelog and work items, the label palette and tags, and the
 * releases of each work item. Every action throws the API's refusal as a `PlanningServiceError` for the caller to
 * show.
 */
export class ReleaseStore implements IReleaseStore {
  releaseMap: Record<string, TRelease> = {};
  releaseIdsMap: Record<string, string[]> = {};
  labelsMap: Record<string, TReleaseLabel[]> = {};
  tagsMap: Record<string, TReleaseTag[]> = {};
  changelogMap: Record<string, TReleaseChangelog> = {};
  workItemsMap: Record<string, TPlanningWorkItem[]> = {};
  workItemReleasesMap: Record<string, string[]> = {};

  private service: TReleaseStoreService;

  constructor(options: { service?: TReleaseStoreService } = {}) {
    makeObservable<ReleaseStore, "putRelease">(this, {
      releaseMap: observable,
      releaseIdsMap: observable,
      labelsMap: observable,
      tagsMap: observable,
      changelogMap: observable,
      workItemsMap: observable,
      workItemReleasesMap: observable,
      fetchReleases: action,
      fetchRelease: action,
      createRelease: action,
      updateRelease: action,
      removeRelease: action,
      setReleaseLabels: action,
      fetchChangelog: action,
      updateChangelog: action,
      generateChangelog: action,
      fetchWorkItems: action,
      addWorkItems: action,
      removeWorkItems: action,
      fetchWorkItemReleases: action,
      addWorkItemToRelease: action,
      removeWorkItemFromRelease: action,
      fetchLabels: action,
      createLabel: action,
      updateLabel: action,
      removeLabel: action,
      fetchTags: action,
      createTag: action,
      updateTag: action,
      removeTag: action,
      putRelease: action,
    });
    this.service = options.service ?? new ReleaseService();
  }

  getRelease = (releaseId: string | null | undefined) => (releaseId ? this.releaseMap[releaseId] : undefined);

  getWorkspaceReleases = (workspaceSlug: string | null | undefined) => {
    const ids = workspaceSlug ? this.releaseIdsMap[workspaceSlug] : undefined;
    return ids?.map((id) => this.releaseMap[id]).filter((release): release is TRelease => !!release);
  };

  private putRelease(workspaceSlug: string, release: TRelease, where: "start" | "end" = "end") {
    this.releaseMap[release.id] = release;
    const ids = this.releaseIdsMap[workspaceSlug];
    if (ids && !ids.includes(release.id))
      this.releaseIdsMap[workspaceSlug] = where === "start" ? [release.id, ...ids] : [...ids, release.id];
  }

  // ------------------------------------------------------------------ releases

  fetchReleases = async (workspaceSlug: string) => {
    const releases = await this.service.list(workspaceSlug);
    runInAction(() => {
      for (const release of releases) this.releaseMap[release.id] = release;
      this.releaseIdsMap[workspaceSlug] = releases.map((release) => release.id);
    });
    return releases;
  };

  fetchRelease = async (workspaceSlug: string, releaseId: string) => {
    const release = await this.service.retrieve(workspaceSlug, releaseId);
    runInAction(() => this.putRelease(workspaceSlug, release));
    return release;
  };

  createRelease = async (workspaceSlug: string, data: TReleasePayload) => {
    const release = await this.service.create(workspaceSlug, data);
    runInAction(() => this.putRelease(workspaceSlug, release, "start"));
    return release;
  };

  updateRelease = async (workspaceSlug: string, releaseId: string, data: TReleasePayload) => {
    const release = await this.service.update(workspaceSlug, releaseId, data);
    runInAction(() => this.putRelease(workspaceSlug, release));
    // Which release is the latest depends on every release's status and date: reload the list's flags.
    const latestMayMove = "status" in data || "is_prerelease" in data || "release_date" in data;
    if (latestMayMove && this.releaseIdsMap[workspaceSlug]) await this.fetchReleases(workspaceSlug).catch(() => []);
    return release;
  };

  removeRelease = async (workspaceSlug: string, releaseId: string) => {
    await this.service.remove(workspaceSlug, releaseId);
    runInAction(() => {
      delete this.releaseMap[releaseId];
      delete this.changelogMap[releaseId];
      delete this.workItemsMap[releaseId];
      const ids = this.releaseIdsMap[workspaceSlug];
      if (ids) this.releaseIdsMap[workspaceSlug] = ids.filter((id) => id !== releaseId);
      for (const [workItemId, releaseIds] of Object.entries(this.workItemReleasesMap)) {
        if (releaseIds.includes(releaseId))
          this.workItemReleasesMap[workItemId] = releaseIds.filter((id) => id !== releaseId);
      }
    });
  };

  setReleaseLabels = async (workspaceSlug: string, releaseId: string, labelIds: string[]) => {
    const current = this.releaseMap[releaseId]?.label_ids ?? [];
    const attach = labelIds.filter((id) => !current.includes(id));
    const detach = current.filter((id) => !labelIds.includes(id));
    if (attach.length > 0) await this.service.attachLabels(workspaceSlug, releaseId, attach);
    if (detach.length > 0) await this.service.detachLabels(workspaceSlug, releaseId, detach);
    const release = this.releaseMap[releaseId];
    if (release) runInAction(() => (this.releaseMap[releaseId] = { ...release, label_ids: [...labelIds] }));
  };

  // ------------------------------------------------------------------ changelog

  fetchChangelog = async (workspaceSlug: string, releaseId: string) => {
    const changelog = await this.service.getChangelog(workspaceSlug, releaseId);
    runInAction(() => (this.changelogMap[releaseId] = changelog));
    return changelog;
  };

  updateChangelog = async (workspaceSlug: string, releaseId: string, data: TReleaseChangelogPayload) => {
    const changelog = await this.service.updateChangelog(workspaceSlug, releaseId, data);
    runInAction(() => (this.changelogMap[releaseId] = changelog));
    return changelog;
  };

  generateChangelog = async (workspaceSlug: string, releaseId: string, save = false) => {
    const draft = await this.service.generateChangelog(workspaceSlug, releaseId, save);
    if (draft.saved) await this.fetchChangelog(workspaceSlug, releaseId);
    return draft;
  };

  // ------------------------------------------------------------------ work items

  fetchWorkItems = async (workspaceSlug: string, releaseId: string) => {
    const workItems = await this.service.listWorkItems(workspaceSlug, releaseId);
    runInAction(() => (this.workItemsMap[releaseId] = workItems));
    return workItems;
  };

  private refreshAfterLinkChange = async (workspaceSlug: string, releaseId: string) => {
    const refreshes: Promise<unknown>[] = [this.fetchRelease(workspaceSlug, releaseId)];
    if (this.workItemsMap[releaseId]) refreshes.push(this.fetchWorkItems(workspaceSlug, releaseId));
    await Promise.all(refreshes);
  };

  addWorkItems = async (workspaceSlug: string, releaseId: string, workItemIds: string[]) => {
    await this.service.addWorkItems(workspaceSlug, releaseId, workItemIds);
    runInAction(() => {
      for (const workItemId of workItemIds) {
        const held = this.workItemReleasesMap[workItemId];
        if (held && !held.includes(releaseId)) this.workItemReleasesMap[workItemId] = [...held, releaseId];
      }
    });
    await this.refreshAfterLinkChange(workspaceSlug, releaseId);
  };

  removeWorkItems = async (workspaceSlug: string, releaseId: string, workItemIds: string[]) => {
    await this.service.removeWorkItems(workspaceSlug, releaseId, workItemIds);
    runInAction(() => {
      const items = this.workItemsMap[releaseId];
      if (items) this.workItemsMap[releaseId] = items.filter((item) => !workItemIds.includes(item.id));
      for (const workItemId of workItemIds) {
        const held = this.workItemReleasesMap[workItemId];
        if (held) this.workItemReleasesMap[workItemId] = held.filter((id) => id !== releaseId);
      }
    });
    await this.refreshAfterLinkChange(workspaceSlug, releaseId);
  };

  fetchWorkItemReleases = async (workspaceSlug: string, workItemId: string) => {
    const releases = await this.service.list(workspaceSlug, workItemId);
    const ids = releases.map((release) => release.id);
    runInAction(() => {
      for (const release of releases) this.releaseMap[release.id] = release;
      this.workItemReleasesMap[workItemId] = ids;
    });
    return ids;
  };

  addWorkItemToRelease = async (workspaceSlug: string, workItemId: string, releaseId: string) => {
    if (!this.workItemReleasesMap[workItemId]) runInAction(() => (this.workItemReleasesMap[workItemId] = []));
    await this.addWorkItems(workspaceSlug, releaseId, [workItemId]);
  };

  removeWorkItemFromRelease = async (workspaceSlug: string, workItemId: string, releaseId: string) => {
    await this.removeWorkItems(workspaceSlug, releaseId, [workItemId]);
  };

  // ------------------------------------------------------------------ labels and tags

  fetchLabels = async (workspaceSlug: string) => {
    const labels = await this.service.listLabels(workspaceSlug);
    runInAction(() => (this.labelsMap[workspaceSlug] = labels));
    return labels;
  };

  createLabel = async (workspaceSlug: string, data: TReleaseLabelPayload) => {
    const label = await this.service.createLabel(workspaceSlug, data);
    runInAction(() => (this.labelsMap[workspaceSlug] = upsert(this.labelsMap[workspaceSlug], label)));
    return label;
  };

  updateLabel = async (workspaceSlug: string, labelId: string, data: TReleaseLabelPayload) => {
    const label = await this.service.updateLabel(workspaceSlug, labelId, data);
    runInAction(() => (this.labelsMap[workspaceSlug] = upsert(this.labelsMap[workspaceSlug], label)));
    return label;
  };

  removeLabel = async (workspaceSlug: string, labelId: string) => {
    await this.service.removeLabel(workspaceSlug, labelId);
    runInAction(() => {
      const labels = this.labelsMap[workspaceSlug];
      if (labels) this.labelsMap[workspaceSlug] = labels.filter((label) => label.id !== labelId);
      for (const release of Object.values(this.releaseMap)) {
        if (release.label_ids.includes(labelId))
          this.releaseMap[release.id] = { ...release, label_ids: release.label_ids.filter((id) => id !== labelId) };
      }
    });
  };

  fetchTags = async (workspaceSlug: string) => {
    const tags = await this.service.listTags(workspaceSlug);
    runInAction(() => (this.tagsMap[workspaceSlug] = tags));
    return tags;
  };

  createTag = async (workspaceSlug: string, data: TReleaseTagPayload) => {
    const tag = await this.service.createTag(workspaceSlug, data);
    runInAction(() => (this.tagsMap[workspaceSlug] = upsert(this.tagsMap[workspaceSlug], tag, "start")));
    return tag;
  };

  updateTag = async (workspaceSlug: string, tagId: string, data: TReleaseTagPayload) => {
    const tag = await this.service.updateTag(workspaceSlug, tagId, data);
    runInAction(() => (this.tagsMap[workspaceSlug] = upsert(this.tagsMap[workspaceSlug], tag)));
    return tag;
  };

  removeTag = async (workspaceSlug: string, tagId: string) => {
    await this.service.removeTag(workspaceSlug, tagId);
    runInAction(() => {
      const tags = this.tagsMap[workspaceSlug];
      if (tags) this.tagsMap[workspaceSlug] = tags.filter((tag) => tag.id !== tagId);
      // The API clears the tag on its releases.
      for (const release of Object.values(this.releaseMap)) {
        if (release.tag === tagId) this.releaseMap[release.id] = { ...release, tag: null };
      }
    });
  };
}
