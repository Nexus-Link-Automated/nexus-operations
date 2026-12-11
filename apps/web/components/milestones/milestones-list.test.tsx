/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeMilestoneService, makeMilestone, progress } from "@/components/planning/test-utils";
import { MilestoneStore } from "@/store/milestone.store";

const mocks = vi.hoisted(() => ({ store: undefined as unknown, role: 15 as number | undefined }));

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) => (params ? `${key} ${JSON.stringify(params)}` : key),
  }),
}));
vi.mock("@plane/blocks/toast", () => ({ setToast: vi.fn() }));
vi.mock("@/hooks/store/use-milestone", () => ({ useMilestone: () => mocks.store }));
vi.mock("@/hooks/store/user", () => ({
  useUserPermissions: () => ({ getProjectRoleByWorkspaceSlugAndProjectId: () => mocks.role }),
  useUser: () => ({ data: { id: "me" } }),
}));

// oxlint-disable-next-line import/first -- the module under test must load after the mocks
import { isOverdue, MilestonesList, sortMilestones } from "./milestones-list";

const late = makeMilestone("m1", { title: "Beta", target_date: "2026-01-01", progress: progress({ started: 1 }) });
const done = makeMilestone("m2", { title: "Alpha", target_date: "2025-06-01", progress: progress({ completed: 2 }) });
const undated = makeMilestone("m3", { title: "Someday" });

describe("milestone helpers", () => {
  it("sorts by target date, undated last", () => {
    expect(sortMilestones([undated, late, done]).map((milestone) => milestone.id)).toEqual(["m2", "m1", "m3"]);
  });

  it("flags a past target date with work left as overdue", () => {
    expect(isOverdue(late, "2026-12-09")).toBe(true);
    expect(isOverdue(done, "2026-12-09")).toBe(false);
    expect(isOverdue(undated, "2026-12-09")).toBe(false);
    expect(isOverdue(late, "2025-12-31")).toBe(false);
  });
});

describe("MilestonesList", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.role = 15;
  });

  function setup(milestones = [undated, late, done]) {
    const service = fakeMilestoneService({ list: vi.fn().mockResolvedValue(milestones) });
    mocks.store = new MilestoneStore({ service });
    render(
      <MemoryRouter>
        <MilestonesList workspaceSlug="acme" projectId="p1" />
      </MemoryRouter>
    );
    return service;
  }

  it("lists the project's milestones soonest first with progress, flagging overdue ones", async () => {
    const service = setup();
    const beta = await screen.findByRole("link", { name: "Beta" });
    expect(beta.getAttribute("href")).toContain("/acme/projects/p1/milestones/m1");
    const names = screen.getAllByRole("link").map((link) => link.textContent);
    expect(names).toEqual(["Alpha", "Beta", "Someday"]);
    expect(within(beta.closest("tr")!).getByText("project_milestones.overdue")).toBeTruthy();
    expect(service.list).toHaveBeenCalledWith("acme", "p1");
    expect(screen.getByRole("button", { name: "project_milestones.add" })).toBeTruthy();
  });

  it("gives project guests the list without the add button", async () => {
    mocks.role = 5;
    setup();
    await screen.findByRole("link", { name: "Beta" });
    expect(screen.queryByRole("button", { name: "project_milestones.add" })).toBeNull();
  });

  it("shows the empty state", async () => {
    setup([]);
    expect(await screen.findByText("project_milestones.empty.title")).toBeTruthy();
  });
});
