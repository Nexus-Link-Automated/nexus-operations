/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { describe, expect, it, vi } from "vitest";
import { fakeMilestoneService, makeMilestone, makePlanningWorkItem, progress } from "@/components/planning/test-utils";
import { MilestoneStore } from "./milestone.store";

describe("MilestoneStore", () => {
  it("lists a project's milestones and adds new ones first", async () => {
    const service = fakeMilestoneService({
      list: vi.fn().mockResolvedValue([makeMilestone("m1")]),
      create: vi.fn().mockResolvedValue(makeMilestone("m2")),
      update: vi.fn().mockResolvedValue(makeMilestone("m1", { title: "GA" })),
    });
    const store = new MilestoneStore({ service });

    await store.fetchMilestones("acme", "p1");
    await store.createMilestone("acme", "p1", { title: "Beta" });
    await store.updateMilestone("acme", "p1", "m1", { title: "GA" });

    expect(store.getProjectMilestones("p1")?.map((milestone) => milestone.title)).toEqual(["Milestone m2", "GA"]);
    expect(service.list).toHaveBeenCalledWith("acme", "p1");
  });

  it("forgets a deleted milestone, and the work items it held", async () => {
    const service = fakeMilestoneService({ list: vi.fn().mockResolvedValue([makeMilestone("m1")]) });
    const store = new MilestoneStore({ service });
    await store.fetchMilestones("acme", "p1");
    await store.fetchWorkItemMilestone("acme", "p1", "w1");
    expect(store.workItemMilestoneMap.w1).toBe("m1");

    await store.removeMilestone("acme", "p1", "m1");

    expect(store.getProjectMilestones("p1")).toEqual([]);
    expect(store.workItemMilestoneMap.w1).toBeNull();
  });

  it("reads a work item's milestone, or none", async () => {
    const service = fakeMilestoneService({ list: vi.fn().mockResolvedValue([]) });
    const store = new MilestoneStore({ service });
    expect(await store.fetchWorkItemMilestone("acme", "p1", "w1")).toBeNull();
    expect(service.list).toHaveBeenCalledWith("acme", "p1", "w1");
    expect(store.workItemMilestoneMap.w1).toBeNull();
  });

  it("moves a work item between milestones and reloads both", async () => {
    const service = fakeMilestoneService({
      list: vi.fn().mockResolvedValue([makeMilestone("m1")]),
      listWorkItems: vi.fn().mockResolvedValue([makePlanningWorkItem("w1")]),
      retrieve: vi
        .fn()
        .mockImplementation(async (_slug: string, _project: string, id: string) =>
          makeMilestone(id, { progress: progress({ started: id === "m2" ? 1 : 0 }) })
        ),
    });
    const store = new MilestoneStore({ service });
    await store.fetchWorkItemMilestone("acme", "p1", "w1");
    await store.fetchWorkItems("acme", "p1", "m1");
    service.listWorkItems.mockResolvedValue([]);

    await store.setWorkItemMilestone("acme", "p1", "w1", "m2");

    expect(service.addWorkItems).toHaveBeenCalledWith("acme", "p1", "m2", ["w1"]);
    expect(store.workItemMilestoneMap.w1).toBe("m2");
    expect(store.workItemsMap.m1).toEqual([]);
    expect(service.retrieve).toHaveBeenCalledWith("acme", "p1", "m1");
    expect(service.retrieve).toHaveBeenCalledWith("acme", "p1", "m2");
    expect(store.getMilestone("m2")?.progress.started).toBe(1);
  });

  it("takes a work item out of its milestone", async () => {
    const service = fakeMilestoneService({ list: vi.fn().mockResolvedValue([makeMilestone("m1")]) });
    const store = new MilestoneStore({ service });
    await store.fetchWorkItemMilestone("acme", "p1", "w1");

    await store.setWorkItemMilestone("acme", "p1", "w1", null);

    expect(service.removeWorkItems).toHaveBeenCalledWith("acme", "p1", "m1", ["w1"]);
    expect(store.workItemMilestoneMap.w1).toBeNull();
  });

  it("does nothing when the milestone does not change", async () => {
    const service = fakeMilestoneService({ list: vi.fn().mockResolvedValue([makeMilestone("m1")]) });
    const store = new MilestoneStore({ service });
    await store.fetchWorkItemMilestone("acme", "p1", "w1");
    await store.setWorkItemMilestone("acme", "p1", "w1", "m1");
    expect(service.addWorkItems).not.toHaveBeenCalled();
    expect(service.removeWorkItems).not.toHaveBeenCalled();
  });
});
