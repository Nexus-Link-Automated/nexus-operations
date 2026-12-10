/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { describe, expect, it, vi } from "vitest";
import { AutomationRuleService, AutomationServiceError } from "./automation-rule.service";

type TSpied = {
  get: () => Promise<unknown>;
  post: () => Promise<unknown>;
  patch: () => Promise<unknown>;
  delete: () => Promise<unknown>;
};

function service() {
  const automations = new AutomationRuleService("http://api");
  const spied = automations as unknown as TSpied;
  return {
    automations,
    get: vi.spyOn(spied, "get"),
    post: vi.spyOn(spied, "post"),
    patch: vi.spyOn(spied, "patch"),
    remove: vi.spyOn(spied, "delete"),
  };
}

const PROJECT = { workspaceSlug: "acme", projectId: "p1" };
const WORKSPACE = { workspaceSlug: "acme", projectId: null };
const RULE = { name: "R", trigger_type: "manual", actions: [{ type: "set_priority", config: { priority: "high" } }] };

describe("AutomationRuleService", () => {
  it("uses the project's or the workspace's session routes", async () => {
    const { automations, get, post, patch, remove } = service();
    get.mockResolvedValue({ data: { results: [{ id: "r1" }] } });
    post.mockResolvedValue({ data: { id: "r2" } });
    patch.mockResolvedValue({ data: { id: "r2", enabled: false } });
    remove.mockResolvedValue({ data: undefined });

    expect(await automations.list(PROJECT)).toEqual([{ id: "r1" }]);
    expect(get).toHaveBeenLastCalledWith("/api/workspaces/acme/projects/p1/automations/");
    await automations.list(WORKSPACE);
    expect(get).toHaveBeenLastCalledWith("/api/workspaces/acme/automations/");

    expect(await automations.create(PROJECT, RULE)).toEqual({ id: "r2" });
    expect(post).toHaveBeenLastCalledWith("/api/workspaces/acme/projects/p1/automations/", RULE);
    await automations.update(PROJECT, "r2", { enabled: false });
    expect(patch).toHaveBeenLastCalledWith("/api/workspaces/acme/projects/p1/automations/r2/", { enabled: false });
    await automations.remove(WORKSPACE, "r2");
    expect(remove).toHaveBeenLastCalledWith("/api/workspaces/acme/automations/r2/");
  });

  it("tests, runs and reads runs", async () => {
    const { automations, get, post } = service();
    post.mockResolvedValue({ data: { would_run: true } });
    get.mockResolvedValue({ data: { results: [{ id: "run1" }] } });

    await automations.test(PROJECT, "r1", "w1");
    expect(post).toHaveBeenLastCalledWith("/api/workspaces/acme/projects/p1/automations/r1/test/", {
      work_item_id: "w1",
    });
    await automations.test(PROJECT, "r1", null);
    expect(post).toHaveBeenLastCalledWith("/api/workspaces/acme/projects/p1/automations/r1/test/", {});
    await automations.testDraft(PROJECT, { trigger_type: "manual", actions: RULE.actions }, "w1");
    expect(post).toHaveBeenLastCalledWith("/api/workspaces/acme/projects/p1/automations/test/", {
      trigger_type: "manual",
      actions: RULE.actions,
      work_item_id: "w1",
    });
    await automations.run(PROJECT, "r1", "w1");
    expect(post).toHaveBeenLastCalledWith("/api/workspaces/acme/projects/p1/automations/r1/run/", {
      work_item_id: "w1",
    });

    expect(await automations.listRuns(PROJECT, "r1", "failed")).toEqual([{ id: "run1" }]);
    expect(get).toHaveBeenLastCalledWith("/api/workspaces/acme/projects/p1/automations/r1/runs/", {
      params: { status: "failed" },
    });
    get.mockResolvedValue({ data: { id: "run1" } });
    await automations.getRun(PROJECT, "r1", "run1");
    expect(get).toHaveBeenLastCalledWith("/api/workspaces/acme/projects/p1/automations/r1/runs/run1/");
    await automations.getTypes("acme");
    expect(get).toHaveBeenLastCalledWith("/api/workspaces/acme/automation-types/");
  });

  it("pages through runs with the API's cursor", async () => {
    const { automations, get } = service();
    get.mockResolvedValueOnce({
      data: { results: [{ id: "run1" }], next_cursor: "50:1:0", next_page_results: true },
    });
    expect(await automations.listRunsPage(PROJECT, "r1")).toEqual({ results: [{ id: "run1" }], nextCursor: "50:1:0" });
    expect(get).toHaveBeenLastCalledWith("/api/workspaces/acme/projects/p1/automations/r1/runs/", undefined);

    // The last page: the API still sends a next cursor, but says there is nothing behind it.
    get.mockResolvedValueOnce({
      data: { results: [{ id: "run2" }], next_cursor: "50:2:0", next_page_results: false },
    });
    expect(await automations.listRunsPage(WORKSPACE, "r1", { cursor: "50:1:0", status: "failed" })).toEqual({
      results: [{ id: "run2" }],
      nextCursor: null,
    });
    expect(get).toHaveBeenLastCalledWith("/api/workspaces/acme/automations/r1/runs/", {
      params: { status: "failed", cursor: "50:1:0" },
    });
  });

  it("throws an invalid rule with its code and each place that is wrong", async () => {
    const { automations, post } = service();
    post.mockRejectedValue({
      response: {
        status: 400,
        data: {
          error: "The rule is not valid.",
          code: "INVALID_RULE",
          errors: { "actions[0].config.state_id": "Not a state of this project.", name: ["Required."] },
        },
      },
    });

    const error = await automations.create(PROJECT, RULE).catch((e) => e);

    expect(error).toBeInstanceOf(AutomationServiceError);
    expect(error.status).toBe(400);
    expect(error.code).toBe("INVALID_RULE");
    expect(error.message).toBe("The rule is not valid.");
    expect(error.fieldErrors).toEqual({
      "actions[0].config.state_id": "Not a state of this project.",
      name: "Required.",
    });
  });

  it("names a network failure", async () => {
    const { automations, get } = service();
    get.mockRejectedValue(new Error("offline"));
    const error = await automations.list(PROJECT).catch((e) => e);
    expect(error).toBeInstanceOf(AutomationServiceError);
    expect(error.status).toBe(0);
    expect(error.fieldErrors).toEqual({});
  });
});
