/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { describe, expect, it, vi } from "vitest";
import {
  InitiativeService,
  MilestoneService,
  PLANNING_PAGE_SIZE,
  PlanningServiceError,
  ReleaseService,
} from "./release.service";

type TSpied = {
  get: () => Promise<unknown>;
  post: () => Promise<unknown>;
  patch: () => Promise<unknown>;
  delete: () => Promise<unknown>;
};

function spies<T extends object>(target: T) {
  return {
    get: vi.spyOn(target as unknown as TSpied, "get"),
    post: vi.spyOn(target as unknown as TSpied, "post"),
    patch: vi.spyOn(target as unknown as TSpied, "patch"),
    del: vi.spyOn(target as unknown as TSpied, "delete"),
  };
}

const page = (results: unknown[], next = false) => ({
  data: { results, total_count: results.length, total_pages: 1, next_page_results: next, prev_page_results: false },
});

const firstPage = { params: { per_page: PLANNING_PAGE_SIZE, cursor: `${PLANNING_PAGE_SIZE}:0:0` } };

describe("ReleaseService", () => {
  it("reads every page of releases from the session route", async () => {
    const releases = new ReleaseService("http://api");
    const { get } = spies(releases);
    get.mockResolvedValueOnce(page([{ id: "r1" }], true)).mockResolvedValueOnce(page([{ id: "r2" }]));

    expect(await releases.list("acme")).toEqual([{ id: "r1" }, { id: "r2" }]);
    expect(get).toHaveBeenNthCalledWith(1, "/api/workspaces/acme/releases/", firstPage);
    expect(get).toHaveBeenNthCalledWith(2, "/api/workspaces/acme/releases/", {
      params: { per_page: PLANNING_PAGE_SIZE, cursor: `${PLANNING_PAGE_SIZE}:1:0` },
    });
  });

  it("filters releases by work item", async () => {
    const releases = new ReleaseService("http://api");
    const { get } = spies(releases);
    get.mockResolvedValue(page([]));
    await releases.list("acme", "w1");
    expect(get).toHaveBeenCalledWith("/api/workspaces/acme/releases/", {
      params: { work_item_id: "w1", ...firstPage.params },
    });
  });

  it("creates, updates and deletes a release", async () => {
    const releases = new ReleaseService("http://api");
    const { get, post, patch, del } = spies(releases);
    post.mockResolvedValue({ data: { id: "r1" } });
    patch.mockResolvedValue({ data: { id: "r1", status: "released" } });
    get.mockResolvedValue({ data: { id: "r1" } });
    del.mockResolvedValue({ data: undefined });

    expect(await releases.create("acme", { name: "v1" })).toEqual({ id: "r1" });
    expect(post).toHaveBeenCalledWith("/api/workspaces/acme/releases/", { name: "v1" });
    expect(await releases.retrieve("acme", "r1")).toEqual({ id: "r1" });
    expect(get).toHaveBeenCalledWith("/api/workspaces/acme/releases/r1/");
    await releases.update("acme", "r1", { status: "released" });
    expect(patch).toHaveBeenCalledWith("/api/workspaces/acme/releases/r1/", { status: "released" });
    await releases.remove("acme", "r1");
    expect(del).toHaveBeenCalledWith("/api/workspaces/acme/releases/r1/");
  });

  it("reads, edits and drafts the changelog", async () => {
    const releases = new ReleaseService("http://api");
    const { get, post, patch } = spies(releases);
    get.mockResolvedValue({ data: { id: "c1", changelog: { description_html: "<p>a</p>" } } });
    patch.mockResolvedValue({ data: { id: "c1" } });
    post.mockResolvedValue({ data: { description_html: "<h3>Completed</h3>", saved: true } });

    await releases.getChangelog("acme", "r1");
    expect(get).toHaveBeenCalledWith("/api/workspaces/acme/releases/r1/changelog/");
    await releases.updateChangelog("acme", "r1", { description_html: "<p>b</p>" });
    expect(patch).toHaveBeenCalledWith("/api/workspaces/acme/releases/r1/changelog/", { description_html: "<p>b</p>" });
    expect((await releases.generateChangelog("acme", "r1", true)).saved).toBe(true);
    expect(post).toHaveBeenCalledWith("/api/workspaces/acme/releases/r1/changelog/generate/", { save: true });
    await releases.generateChangelog("acme", "r1");
    expect(post).toHaveBeenLastCalledWith("/api/workspaces/acme/releases/r1/changelog/generate/", { save: false });
  });

  it("links work items and labels with the API's body shapes", async () => {
    const releases = new ReleaseService("http://api");
    const { get, post, del } = spies(releases);
    get.mockResolvedValue(page([{ id: "w1" }]));
    post.mockResolvedValue({ data: [] });
    del.mockResolvedValue({ data: undefined });

    expect(await releases.listWorkItems("acme", "r1")).toEqual([{ id: "w1" }]);
    expect(get).toHaveBeenCalledWith("/api/workspaces/acme/releases/r1/work-items/", firstPage);
    await releases.addWorkItems("acme", "r1", ["w1", "w2"]);
    expect(post).toHaveBeenCalledWith("/api/workspaces/acme/releases/r1/work-items/", { work_item_ids: ["w1", "w2"] });
    await releases.removeWorkItems("acme", "r1", ["w1"]);
    expect(del).toHaveBeenCalledWith("/api/workspaces/acme/releases/r1/work-items/", { work_item_ids: ["w1"] });
    await releases.attachLabels("acme", "r1", ["l1"]);
    expect(post).toHaveBeenCalledWith("/api/workspaces/acme/releases/r1/labels/", { label_ids: ["l1"] });
    await releases.detachLabels("acme", "r1", ["l1"]);
    expect(del).toHaveBeenCalledWith("/api/workspaces/acme/releases/r1/labels/", { label_ids: ["l1"] });
  });

  it("manages the label palette and tags", async () => {
    const releases = new ReleaseService("http://api");
    const { get, post, patch, del } = spies(releases);
    get.mockResolvedValue(page([]));
    post.mockResolvedValue({ data: { id: "x" } });
    patch.mockResolvedValue({ data: { id: "x" } });
    del.mockResolvedValue({ data: undefined });

    await releases.listLabels("acme");
    expect(get).toHaveBeenCalledWith("/api/workspaces/acme/releases/labels/", firstPage);
    await releases.createLabel("acme", { name: "Web", color: "#f00" });
    expect(post).toHaveBeenCalledWith("/api/workspaces/acme/releases/labels/", { name: "Web", color: "#f00" });
    await releases.updateLabel("acme", "l1", { name: "App" });
    expect(patch).toHaveBeenCalledWith("/api/workspaces/acme/releases/labels/l1/", { name: "App" });
    await releases.removeLabel("acme", "l1");
    expect(del).toHaveBeenCalledWith("/api/workspaces/acme/releases/labels/l1/");
    await releases.listTags("acme");
    expect(get).toHaveBeenCalledWith("/api/workspaces/acme/releases/tags/", firstPage);
    await releases.createTag("acme", { version: "1.0.0" });
    expect(post).toHaveBeenCalledWith("/api/workspaces/acme/releases/tags/", { version: "1.0.0" });
    await releases.updateTag("acme", "t1", { git_tag: "v1" });
    expect(patch).toHaveBeenCalledWith("/api/workspaces/acme/releases/tags/t1/", { git_tag: "v1" });
    await releases.removeTag("acme", "t1");
    expect(del).toHaveBeenCalledWith("/api/workspaces/acme/releases/tags/t1/");
  });

  it("throws a refusal with its status, code and message", async () => {
    const releases = new ReleaseService("http://api");
    const { post } = spies(releases);
    post.mockRejectedValue({
      response: { status: 400, data: { error: "No work items.", code: "NO_WORK_ITEMS" } },
    });
    const error = await releases.generateChangelog("acme", "r1").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PlanningServiceError);
    expect(error).toMatchObject({ status: 400, code: "NO_WORK_ITEMS", message: "No work items." });
  });

  it("reads a serializer's field errors as the message", async () => {
    const releases = new ReleaseService("http://api");
    const { post } = spies(releases);
    post.mockRejectedValue({ response: { status: 400, data: { name: ["A release label named 'x' exists."] } } });
    const error = await releases.createLabel("acme", { name: "x" }).catch((e: unknown) => e);
    expect(error).toMatchObject({ status: 400, code: null, message: "A release label named 'x' exists." });
  });

  it("reports a network failure with status 0", async () => {
    const releases = new ReleaseService("http://api");
    const { get } = spies(releases);
    get.mockRejectedValue(new Error("offline"));
    const error = await releases.retrieve("acme", "r1").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PlanningServiceError);
    expect((error as PlanningServiceError).status).toBe(0);
  });
});

describe("MilestoneService", () => {
  it("uses the project's milestone routes", async () => {
    const milestones = new MilestoneService("http://api");
    const { get, post, patch, del } = spies(milestones);
    get.mockResolvedValue(page([{ id: "m1" }]));
    post.mockResolvedValue({ data: { id: "m1" } });
    patch.mockResolvedValue({ data: { id: "m1" } });
    del.mockResolvedValue({ data: undefined });
    const base = "/api/workspaces/acme/projects/p1/milestones/";

    expect(await milestones.list("acme", "p1")).toEqual([{ id: "m1" }]);
    expect(get).toHaveBeenCalledWith(base, firstPage);
    await milestones.list("acme", "p1", "w1");
    expect(get).toHaveBeenLastCalledWith(base, { params: { work_item_id: "w1", ...firstPage.params } });
    await milestones.create("acme", "p1", { title: "Beta", target_date: "2027-01-31" });
    expect(post).toHaveBeenCalledWith(base, { title: "Beta", target_date: "2027-01-31" });
    await milestones.update("acme", "p1", "m1", { title: "GA" });
    expect(patch).toHaveBeenCalledWith(`${base}m1/`, { title: "GA" });
    await milestones.remove("acme", "p1", "m1");
    expect(del).toHaveBeenCalledWith(`${base}m1/`);
    await milestones.addWorkItems("acme", "p1", "m1", ["w1"]);
    expect(post).toHaveBeenLastCalledWith(`${base}m1/work-items/`, { issues: ["w1"] });
    await milestones.removeWorkItems("acme", "p1", "m1", ["w1"]);
    expect(del).toHaveBeenLastCalledWith(`${base}m1/work-items/`, { issues: ["w1"] });
  });

  it("reads each work item link as the work item", async () => {
    const milestones = new MilestoneService("http://api");
    const { get } = spies(milestones);
    get.mockResolvedValue(
      page([
        { id: "link-1", issue: "w1", name: "Login", sequence_id: 3, project_identifier: "NX", state_group: "started" },
      ])
    );
    const [item] = await milestones.listWorkItems("acme", "p1", "m1");
    expect(item).toMatchObject({ id: "w1", project_id: "p1", name: "Login", sequence_id: 3, state_group: "started" });
  });
});

describe("InitiativeService", () => {
  it("uses the initiative routes", async () => {
    const initiatives = new InitiativeService("http://api");
    const { get, post, patch, del } = spies(initiatives);
    get.mockResolvedValue(page([{ id: "i1" }]));
    post.mockResolvedValue({ data: { id: "i1" } });
    patch.mockResolvedValue({ data: { id: "i1" } });
    del.mockResolvedValue({ data: undefined });
    const base = "/api/workspaces/acme/initiatives/";

    await initiatives.list("acme");
    expect(get).toHaveBeenCalledWith(base, firstPage);
    await initiatives.list("acme", "w1");
    expect(get).toHaveBeenLastCalledWith(base, { params: { work_item_id: "w1", ...firstPage.params } });
    await initiatives.create("acme", { name: "Grow", state: "PLANNED" });
    expect(post).toHaveBeenCalledWith(base, { name: "Grow", state: "PLANNED" });
    await initiatives.update("acme", "i1", { state: "ACTIVE" });
    expect(patch).toHaveBeenCalledWith(`${base}i1/`, { state: "ACTIVE" });
    await initiatives.remove("acme", "i1");
    expect(del).toHaveBeenCalledWith(`${base}i1/`);
    await initiatives.listProjects("acme", "i1");
    expect(get).toHaveBeenLastCalledWith(`${base}i1/projects/`, firstPage);
    await initiatives.addProjects("acme", "i1", ["p1"]);
    expect(post).toHaveBeenLastCalledWith(`${base}i1/projects/`, { project_ids: ["p1"] });
    await initiatives.removeProjects("acme", "i1", ["p1"]);
    expect(del).toHaveBeenLastCalledWith(`${base}i1/projects/`, { project_ids: ["p1"] });
    await initiatives.addWorkItems("acme", "i1", ["w1"]);
    expect(post).toHaveBeenLastCalledWith(`${base}i1/work-items/`, { work_item_ids: ["w1"] });
    await initiatives.removeWorkItems("acme", "i1", ["w1"]);
    expect(del).toHaveBeenLastCalledWith(`${base}i1/work-items/`, { work_item_ids: ["w1"] });
  });

  it("reads a linked work item's project and state from the work item fields", async () => {
    const initiatives = new InitiativeService("http://api");
    const { get } = spies(initiatives);
    get.mockResolvedValue(
      page([
        {
          id: "w1",
          name: "Login",
          project: "p1",
          project_identifier: "NX",
          sequence_id: 4,
          state: "s1",
          state_name: "Done",
          state_group: "completed",
          state_color: "#0f0",
          priority: "high",
        },
      ])
    );
    expect(await initiatives.listWorkItems("acme", "i1")).toEqual([
      {
        id: "w1",
        name: "Login",
        project_id: "p1",
        project_identifier: "NX",
        sequence_id: 4,
        state_id: "s1",
        state_name: "Done",
        state_group: "completed",
        state_color: "#0f0",
        priority: "high",
      },
    ]);
  });
});
