/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PlanningServiceError } from "@plane/services";
import { InitiativeStore } from "@/store/initiative.store";
import { MilestoneStore } from "@/store/milestone.store";
import { ReleaseStore } from "@/store/release.store";
import {
  fakeInitiativeService,
  fakeMilestoneService,
  fakeReleaseService,
  makeInitiative,
  makeMilestone,
  makeRelease,
} from "./test-utils";

const mocks = vi.hoisted(() => ({
  release: undefined as unknown,
  milestone: undefined as unknown,
  initiative: undefined as unknown,
  setToast: vi.fn(),
  workspaceRole: 15 as number | undefined,
  projectRole: 15 as number | undefined,
}));

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) => (params ? `${key} ${JSON.stringify(params)}` : key),
  }),
}));
vi.mock("@plane/blocks/toast", () => ({ setToast: mocks.setToast }));
vi.mock("@/hooks/store/use-release", () => ({ useRelease: () => mocks.release }));
vi.mock("@/hooks/store/use-milestone", () => ({ useMilestone: () => mocks.milestone }));
vi.mock("@/hooks/store/use-initiative", () => ({ useInitiative: () => mocks.initiative }));
vi.mock("@/hooks/store/user", () => ({
  useUserPermissions: () => ({
    getWorkspaceRoleByWorkspaceSlug: () => mocks.workspaceRole,
    getProjectRoleByWorkspaceSlugAndProjectId: () => mocks.projectRole,
  }),
  useUser: () => ({ data: { id: "me" } }),
}));

// oxlint-disable-next-line import/first -- the module under test must load after the mocks
import { WorkItemPlanningPanel } from "./work-item-planning-panel";

const spring = makeRelease("r1", { name: "Spring" });
const summer = makeRelease("r2", { name: "Summer" });
const beta = makeMilestone("m1", { title: "Beta" });
const grow = makeInitiative("i1", { name: "Grow" });

function setup(
  options: {
    release?: Parameters<typeof fakeReleaseService>[0];
    milestone?: Parameters<typeof fakeMilestoneService>[0];
    initiative?: Parameters<typeof fakeInitiativeService>[0];
    disabled?: boolean;
  } = {}
) {
  const releases = fakeReleaseService({
    list: vi
      .fn()
      .mockImplementation(async (_slug: string, workItemId?: string) => (workItemId ? [spring] : [spring, summer])),
    ...options.release,
  });
  const milestones = fakeMilestoneService({
    list: vi
      .fn()
      .mockImplementation(async (_slug: string, _project: string, workItemId?: string) =>
        workItemId ? [beta] : [beta, makeMilestone("m2", { title: "GA" })]
      ),
    ...options.milestone,
  });
  const initiatives = fakeInitiativeService({
    list: vi.fn().mockImplementation(async (_slug: string, workItemId?: string) => (workItemId ? [] : [grow])),
    ...options.initiative,
  });
  mocks.release = new ReleaseStore({ service: releases });
  mocks.milestone = new MilestoneStore({ service: milestones });
  mocks.initiative = new InitiativeStore({ service: initiatives });
  render(
    <MemoryRouter>
      <WorkItemPlanningPanel workspaceSlug="acme" projectId="p1" issueId="w1" disabled={options.disabled ?? false} />
    </MemoryRouter>
  );
  return { releases, milestones, initiatives };
}

describe("WorkItemPlanningPanel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.workspaceRole = 15;
    mocks.projectRole = 15;
  });

  it("shows the work item's releases, milestone and initiatives, each opening its page", async () => {
    const { releases, milestones, initiatives } = setup();
    const link = await screen.findByRole("link", { name: "Spring" });
    expect(link.getAttribute("href")).toContain("/acme/releases/r1");
    expect(releases.list).toHaveBeenCalledWith("acme", "w1");
    expect(milestones.list).toHaveBeenCalledWith("acme", "p1", "w1");
    expect(initiatives.list).toHaveBeenCalledWith("acme", "w1");
    // Members get pickers, filled from the full lists.
    await waitFor(() => expect(releases.list).toHaveBeenCalledWith("acme"));
    expect(screen.getByRole("combobox", { name: /planning.panel.add_to.*releases.title/ })).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "project_milestones.single" })).toBeTruthy();
  });

  it("removes the work item from a release", async () => {
    const { releases } = setup();
    await screen.findByRole("link", { name: "Spring" });

    fireEvent.click(screen.getByRole("button", { name: 'planning.panel.remove_aria {"name":"Spring"}' }));

    await waitFor(() => expect(releases.removeWorkItems).toHaveBeenCalledWith("acme", "r1", ["w1"]));
    await waitFor(() => expect(screen.queryByRole("link", { name: "Spring" })).toBeNull());
    expect(mocks.setToast).toHaveBeenCalledWith({ type: "success", title: 'planning.panel.removed {"name":"Spring"}' });
  });

  it("shows a refused change and keeps the link", async () => {
    setup({ release: { removeWorkItems: vi.fn().mockRejectedValue(new PlanningServiceError(403, {})) } });
    await screen.findByRole("link", { name: "Spring" });

    fireEvent.click(screen.getByRole("button", { name: 'planning.panel.remove_aria {"name":"Spring"}' }));

    await waitFor(() =>
      expect(mocks.setToast).toHaveBeenCalledWith({
        type: "error",
        title: "planning.panel.failed",
        message: "planning.errors.forbidden",
      })
    );
    expect(screen.getByRole("link", { name: "Spring" })).toBeTruthy();
  });

  it("shows guests the links without any action, and loads no pickers", async () => {
    mocks.workspaceRole = 5;
    mocks.projectRole = 5;
    const { releases, milestones } = setup();
    await screen.findByRole("link", { name: "Spring" });
    expect(await screen.findByRole("link", { name: "Beta" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /planning.panel.remove_aria/ })).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(releases.list).not.toHaveBeenCalledWith("acme");
    expect(milestones.list).not.toHaveBeenCalledWith("acme", "p1");
    expect(within(screen.getByTestId("work-item-initiatives")).getByText("planning.panel.none")).toBeTruthy();
  });

  it("shows a read-only sidebar's links without actions", async () => {
    setup({ disabled: true });
    await screen.findByRole("link", { name: "Spring" });
    expect(screen.queryByRole("button", { name: /planning.panel.remove_aria/ })).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();
  });

  it("hides the milestone from someone outside the project", async () => {
    mocks.projectRole = undefined;
    const { milestones } = setup();
    await screen.findByRole("link", { name: "Spring" });
    expect(screen.queryByTestId("work-item-milestone")).toBeNull();
    expect(milestones.list).not.toHaveBeenCalled();
  });

  it("is hidden until the workspace role is known", async () => {
    mocks.workspaceRole = undefined;
    const { releases } = setup();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryByText("planning.panel.title")).toBeNull();
    expect(releases.list).not.toHaveBeenCalled();
  });
});
