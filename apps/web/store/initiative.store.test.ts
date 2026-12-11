/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { describe, expect, it, vi } from "vitest";
import {
  fakeInitiativeService,
  makeInitiative,
  makePlanningWorkItem,
  progress,
} from "@/components/planning/test-utils";
import { InitiativeStore } from "./initiative.store";

describe("InitiativeStore", () => {
  it("lists, creates, updates and deletes initiatives", async () => {
    const service = fakeInitiativeService({
      list: vi.fn().mockResolvedValue([makeInitiative("i1")]),
      create: vi.fn().mockResolvedValue(makeInitiative("i2")),
      update: vi.fn().mockResolvedValue(makeInitiative("i1", { state: "ACTIVE" })),
    });
    const store = new InitiativeStore({ service });

    await store.fetchInitiatives("acme");
    await store.createInitiative("acme", { name: "Grow" });
    await store.updateInitiative("acme", "i1", { state: "ACTIVE" });
    expect(store.getWorkspaceInitiatives("acme")?.map((initiative) => initiative.id)).toEqual(["i2", "i1"]);
    expect(store.getInitiative("i1")?.state).toBe("ACTIVE");

    await store.removeInitiative("acme", "i2");
    expect(store.initiativeIdsMap.acme).toEqual(["i1"]);
    expect(store.getInitiative("i2")).toBeUndefined();
  });

  it("adds and removes projects", async () => {
    const project = { id: "p1", name: "Nexus", identifier: "NX" };
    const service = fakeInitiativeService({ listProjects: vi.fn().mockResolvedValue([project]) });
    const store = new InitiativeStore({ service });

    await store.addProjects("acme", "i1", ["p1"]);
    expect(service.addProjects).toHaveBeenCalledWith("acme", "i1", ["p1"]);
    expect(store.projectsMap.i1).toEqual([project]);

    await store.removeProjects("acme", "i1", ["p1"]);
    expect(service.removeProjects).toHaveBeenCalledWith("acme", "i1", ["p1"]);
    expect(store.projectsMap.i1).toEqual([]);
  });

  it("adds and removes work items, then reloads the progress", async () => {
    const service = fakeInitiativeService({
      retrieve: vi.fn().mockResolvedValue(makeInitiative("i1", { progress: progress({ backlog: 1 }) })),
      listWorkItems: vi
        .fn()
        .mockResolvedValueOnce([])
        .mockResolvedValue([makePlanningWorkItem("w1")]),
    });
    const store = new InitiativeStore({ service });
    await store.fetchWorkItems("acme", "i1");

    await store.addWorkItems("acme", "i1", ["w1"]);
    expect(store.workItemsMap.i1.map((item) => item.id)).toEqual(["w1"]);
    expect(store.getInitiative("i1")?.progress.total).toBe(1);

    service.listWorkItems.mockResolvedValue([]);
    await store.removeWorkItems("acme", "i1", ["w1"]);
    expect(store.workItemsMap.i1).toEqual([]);
  });

  it("tracks the initiatives of a work item from the sidebar", async () => {
    const service = fakeInitiativeService({ list: vi.fn().mockResolvedValue([makeInitiative("i1")]) });
    const store = new InitiativeStore({ service });

    expect(await store.fetchWorkItemInitiatives("acme", "w1")).toEqual(["i1"]);
    expect(service.list).toHaveBeenCalledWith("acme", "w1");

    await store.addWorkItemToInitiative("acme", "w1", "i2");
    expect(store.workItemInitiativesMap.w1).toEqual(["i1", "i2"]);
    await store.removeWorkItemFromInitiative("acme", "w1", "i1");
    expect(store.workItemInitiativesMap.w1).toEqual(["i2"]);
  });
});
