/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { describe, expect, it, vi } from "vitest";
import { PlanningServiceError } from "@plane/services";
import {
  fakeReleaseService,
  makeChangelog,
  makeLabel,
  makePlanningWorkItem,
  makeRelease,
  makeTag,
  progress,
} from "@/components/planning/test-utils";
import { ReleaseStore } from "./release.store";

describe("ReleaseStore", () => {
  it("lists a workspace's releases in the API's order", async () => {
    const service = fakeReleaseService({ list: vi.fn().mockResolvedValue([makeRelease("r2"), makeRelease("r1")]) });
    const store = new ReleaseStore({ service });

    await store.fetchReleases("acme");

    expect(store.getWorkspaceReleases("acme")?.map((release) => release.id)).toEqual(["r2", "r1"]);
    expect(store.getWorkspaceReleases("other")).toBeUndefined();
    expect(service.list).toHaveBeenCalledWith("acme");
  });

  it("puts a new release first, and a fetched one in the list once", async () => {
    const service = fakeReleaseService({
      list: vi.fn().mockResolvedValue([makeRelease("r1")]),
      create: vi.fn().mockResolvedValue(makeRelease("r2")),
    });
    const store = new ReleaseStore({ service });
    await store.fetchReleases("acme");

    await store.createRelease("acme", { name: "v2" });
    await store.fetchRelease("acme", "r1");

    expect(store.releaseIdsMap.acme).toEqual(["r2", "r1"]);
  });

  it("reloads the list after a status change, since the latest release may move", async () => {
    const service = fakeReleaseService({
      list: vi
        .fn()
        .mockResolvedValueOnce([makeRelease("r1", { is_latest: true }), makeRelease("r2")])
        .mockResolvedValueOnce([makeRelease("r1"), makeRelease("r2", { is_latest: true, status: "released" })]),
      update: vi.fn().mockResolvedValue(makeRelease("r2", { is_latest: true, status: "released" })),
    });
    const store = new ReleaseStore({ service });
    await store.fetchReleases("acme");

    await store.updateRelease("acme", "r2", { status: "released" });

    expect(store.getRelease("r1")?.is_latest).toBe(false);
    expect(store.getRelease("r2")?.is_latest).toBe(true);
    expect(service.list).toHaveBeenCalledTimes(2);

    service.update.mockResolvedValue(makeRelease("r2", { name: "Renamed", is_latest: true }));
    await store.updateRelease("acme", "r2", { name: "Renamed" });
    expect(service.list).toHaveBeenCalledTimes(2);
  });

  it("forgets a deleted release everywhere", async () => {
    const service = fakeReleaseService({
      list: vi
        .fn()
        .mockResolvedValueOnce([makeRelease("r1"), makeRelease("r2")])
        .mockResolvedValue([makeRelease("r1")]),
    });
    const store = new ReleaseStore({ service });
    await store.fetchReleases("acme");
    await store.fetchWorkItemReleases("acme", "w1");

    await store.removeRelease("acme", "r1");

    expect(store.releaseIdsMap.acme).toEqual(["r2"]);
    expect(store.getRelease("r1")).toBeUndefined();
    expect(store.workItemReleasesMap.w1).toEqual([]);
  });

  it("keeps the release when the API refuses the delete", async () => {
    const service = fakeReleaseService({
      list: vi.fn().mockResolvedValue([makeRelease("r1")]),
      remove: vi.fn().mockRejectedValue(new PlanningServiceError(403, { error: "Only the creator" })),
    });
    const store = new ReleaseStore({ service });
    await store.fetchReleases("acme");

    await expect(store.removeRelease("acme", "r1")).rejects.toBeInstanceOf(PlanningServiceError);
    expect(store.getRelease("r1")).toBeDefined();
  });

  it("attaches and detaches labels to match the chosen set", async () => {
    const service = fakeReleaseService({
      list: vi.fn().mockResolvedValue([makeRelease("r1", { label_ids: ["a", "b"] })]),
    });
    const store = new ReleaseStore({ service });
    await store.fetchReleases("acme");

    await store.setReleaseLabels("acme", "r1", ["b", "c"]);

    expect(service.attachLabels).toHaveBeenCalledWith("acme", "r1", ["c"]);
    expect(service.detachLabels).toHaveBeenCalledWith("acme", "r1", ["a"]);
    expect(store.getRelease("r1")?.label_ids).toEqual(["b", "c"]);

    await store.setReleaseLabels("acme", "r1", ["c", "b"]);
    expect(service.attachLabels).toHaveBeenCalledTimes(1);
    expect(service.detachLabels).toHaveBeenCalledTimes(1);
  });

  it("adds and removes work items, then reloads the release's progress and items", async () => {
    const service = fakeReleaseService({
      retrieve: vi.fn().mockResolvedValue(makeRelease("r1", { progress: progress({ completed: 1 }) })),
      listWorkItems: vi
        .fn()
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([makePlanningWorkItem("w1")])
        .mockResolvedValue([]),
    });
    const store = new ReleaseStore({ service });
    await store.fetchWorkItems("acme", "r1");

    await store.addWorkItems("acme", "r1", ["w1"]);
    expect(service.addWorkItems).toHaveBeenCalledWith("acme", "r1", ["w1"]);
    expect(store.workItemsMap.r1.map((item) => item.id)).toEqual(["w1"]);
    expect(store.getRelease("r1")?.progress.completed).toBe(1);

    await store.removeWorkItems("acme", "r1", ["w1"]);
    expect(service.removeWorkItems).toHaveBeenCalledWith("acme", "r1", ["w1"]);
    expect(store.workItemsMap.r1).toEqual([]);
  });

  it("tracks the releases of a work item from the sidebar", async () => {
    const service = fakeReleaseService({ list: vi.fn().mockResolvedValue([makeRelease("r1")]) });
    const store = new ReleaseStore({ service });

    expect(await store.fetchWorkItemReleases("acme", "w1")).toEqual(["r1"]);
    expect(service.list).toHaveBeenCalledWith("acme", "w1");

    await store.addWorkItemToRelease("acme", "w1", "r2");
    expect(store.workItemReleasesMap.w1).toEqual(["r1", "r2"]);
    expect(service.addWorkItems).toHaveBeenCalledWith("acme", "r2", ["w1"]);

    await store.removeWorkItemFromRelease("acme", "w1", "r1");
    expect(store.workItemReleasesMap.w1).toEqual(["r2"]);
    expect(service.removeWorkItems).toHaveBeenCalledWith("acme", "r1", ["w1"]);
  });

  it("reloads the changelog after a saved draft, but not after a preview", async () => {
    const service = fakeReleaseService({
      generateChangelog: vi
        .fn()
        .mockResolvedValueOnce({ description_html: "<h3>Done</h3>", saved: false, work_item_count: 1 })
        .mockResolvedValueOnce({ description_html: "<h3>Done</h3>", saved: true, work_item_count: 1 }),
      getChangelog: vi.fn().mockResolvedValue(makeChangelog("r1", "<h3>Done</h3>")),
    });
    const store = new ReleaseStore({ service });

    await store.generateChangelog("acme", "r1");
    expect(service.getChangelog).not.toHaveBeenCalled();
    expect(store.changelogMap.r1).toBeUndefined();

    await store.generateChangelog("acme", "r1", true);
    expect(service.generateChangelog).toHaveBeenLastCalledWith("acme", "r1", true);
    expect(store.changelogMap.r1.changelog.description_html).toBe("<h3>Done</h3>");
  });

  it("saves an edited changelog", async () => {
    const service = fakeReleaseService({
      updateChangelog: vi.fn().mockResolvedValue(makeChangelog("r1", "<p>New</p>")),
    });
    const store = new ReleaseStore({ service });
    await store.updateChangelog("acme", "r1", { description_html: "<p>New</p>" });
    expect(store.changelogMap.r1.changelog.description_html).toBe("<p>New</p>");
  });

  it("manages the label palette and drops a removed label from its releases", async () => {
    const service = fakeReleaseService({
      list: vi.fn().mockResolvedValue([makeRelease("r1", { label_ids: ["l1", "l2"] })]),
      listLabels: vi.fn().mockResolvedValue([makeLabel("l1"), makeLabel("l2")]),
      createLabel: vi.fn().mockResolvedValue(makeLabel("l3")),
      updateLabel: vi.fn().mockResolvedValue(makeLabel("l2", { name: "Renamed" })),
    });
    const store = new ReleaseStore({ service });
    await store.fetchReleases("acme");
    await store.fetchLabels("acme");

    await store.createLabel("acme", { name: "Label l3" });
    await store.updateLabel("acme", "l2", { name: "Renamed" });
    await store.removeLabel("acme", "l1");

    expect(store.labelsMap.acme.map((label) => label.name)).toEqual(["Renamed", "Label l3"]);
    expect(store.getRelease("r1")?.label_ids).toEqual(["l2"]);
  });

  it("manages tags and clears a removed tag from its releases", async () => {
    const service = fakeReleaseService({
      list: vi.fn().mockResolvedValue([makeRelease("r1", { tag: "t1" })]),
      listTags: vi.fn().mockResolvedValue([makeTag("t1")]),
      createTag: vi.fn().mockResolvedValue(makeTag("t2")),
      updateTag: vi.fn().mockResolvedValue(makeTag("t2", { git_tag: "v2" })),
    });
    const store = new ReleaseStore({ service });
    await store.fetchReleases("acme");
    await store.fetchTags("acme");

    await store.createTag("acme", { version: "1.0.t2" });
    await store.updateTag("acme", "t2", { git_tag: "v2" });
    expect(store.tagsMap.acme.map((tag) => tag.id)).toEqual(["t2", "t1"]);
    expect(store.tagsMap.acme[0].git_tag).toBe("v2");

    await store.removeTag("acme", "t1");
    expect(store.tagsMap.acme.map((tag) => tag.id)).toEqual(["t2"]);
    expect(store.getRelease("r1")?.tag).toBeNull();
  });
});
