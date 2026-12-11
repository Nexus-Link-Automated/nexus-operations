/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { describe, expect, it, vi } from "vitest";
import { PlanningServiceError } from "@plane/services";
import { progress } from "./test-utils";

const mocks = vi.hoisted(() => ({ workspaceRole: 15 as number | undefined, projectRole: 15 as number | undefined }));

vi.mock("@/hooks/store/user", () => ({
  useUserPermissions: () => ({
    getWorkspaceRoleByWorkspaceSlug: () => mocks.workspaceRole,
    getProjectRoleByWorkspaceSlugAndProjectId: () => mocks.projectRole,
  }),
  useUser: () => ({ data: { id: "me" } }),
}));

// oxlint-disable-next-line import/first -- the module under test must load after the mocks
import {
  dateOrNull,
  isBefore,
  planningErrorMessage,
  progressPercent,
  textToHtml,
  useProjectPlanningAccess,
  useWorkspacePlanningAccess,
  workItemKey,
} from "./helpers";

const t = (key: string) => key;

describe("planning access", () => {
  it("lets guests read, members edit and delete their own, admins delete anything", () => {
    mocks.workspaceRole = 5;
    let access = useWorkspacePlanningAccess("acme");
    expect([access.isLoaded, access.canRead, access.canEdit, access.isAdmin]).toEqual([true, true, false, false]);
    expect(access.canDelete("me")).toBe(false);

    mocks.workspaceRole = 15;
    access = useWorkspacePlanningAccess("acme");
    expect([access.canRead, access.canEdit, access.isAdmin]).toEqual([true, true, false]);
    expect(access.canDelete("me")).toBe(true);
    expect(access.canDelete("someone-else")).toBe(false);
    expect(access.canDelete(null)).toBe(false);

    mocks.workspaceRole = 20;
    access = useWorkspacePlanningAccess("acme");
    expect(access.canDelete("someone-else")).toBe(true);
  });

  it("gates nothing open until the role is known", () => {
    mocks.workspaceRole = undefined;
    const access = useWorkspacePlanningAccess("acme");
    expect([access.isLoaded, access.canRead, access.canEdit]).toEqual([false, false, false]);
  });

  it("decides milestones by the project role", () => {
    mocks.workspaceRole = 20;
    mocks.projectRole = 5;
    const access = useProjectPlanningAccess("acme", "p1");
    expect([access.canRead, access.canEdit]).toEqual([true, false]);
    mocks.projectRole = undefined;
    expect(useProjectPlanningAccess("acme", "p1").canRead).toBe(false);
  });
});

describe("planning helpers", () => {
  it("counts completed and cancelled work items as done", () => {
    expect(progressPercent(progress({ completed: 1, cancelled: 1, started: 2 }))).toBe(50);
    expect(progressPercent(progress())).toBe(0);
    expect(progressPercent(undefined)).toBe(0);
    expect(progressPercent(progress({ completed: 1, unstarted: 2 }))).toBe(33);
  });

  it("explains the API's refusals", () => {
    expect(planningErrorMessage(t, new PlanningServiceError(400, { error: "x", code: "NO_WORK_ITEMS" }))).toBe(
      "planning.errors.NO_WORK_ITEMS"
    );
    expect(planningErrorMessage(t, new PlanningServiceError(403, { error: "Only the creator" }))).toBe(
      "planning.errors.forbidden"
    );
    expect(planningErrorMessage(t, new PlanningServiceError(404, {}))).toBe("planning.errors.not_found");
    expect(planningErrorMessage(t, new PlanningServiceError(400, { name: ["Taken."] }))).toBe("Taken.");
    expect(planningErrorMessage(t, new PlanningServiceError(500, { error: "boom" }))).toBe("planning.errors.generic");
    expect(planningErrorMessage(t, new Error("x"))).toBe("planning.errors.generic");
  });

  it("formats keys, text and dates for the API", () => {
    expect(workItemKey({ project_identifier: "NX", sequence_id: 12 })).toBe("NX-12");
    expect(textToHtml("a <b>\nsecond")).toBe("<p>a &lt;b&gt;</p><p>second</p>");
    expect(textToHtml("  ")).toBe("<p></p>");
    expect(dateOrNull("")).toBeNull();
    expect(dateOrNull("2027-01-31")).toBe("2027-01-31");
    expect(isBefore("2027-01-01", "2027-02-01")).toBe(true);
    expect(isBefore("", "2027-02-01")).toBe(false);
  });
});
