/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PlanningServiceError } from "@plane/services";
import { fakeInitiativeService, makeInitiative, progress } from "@/components/planning/test-utils";
import { InitiativeStore } from "@/store/initiative.store";

const mocks = vi.hoisted(() => ({ store: undefined as unknown, role: 15 as number | undefined }));

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) => (params ? `${key} ${JSON.stringify(params)}` : key),
  }),
}));
vi.mock("@plane/blocks/toast", () => ({ setToast: vi.fn() }));
vi.mock("@/hooks/store/use-initiative", () => ({ useInitiative: () => mocks.store }));
vi.mock("@/hooks/store/use-member", () => ({
  useMember: () => ({
    getUserDetails: (id: string) => (id === "u1" ? { id, display_name: "Ada" } : undefined),
    workspace: { getWorkspaceMemberIds: () => ["u1"] },
  }),
}));
vi.mock("@/hooks/store/user", () => ({
  useUserPermissions: () => ({ getWorkspaceRoleByWorkspaceSlug: () => mocks.role }),
  useUser: () => ({ data: { id: "me" } }),
}));

// oxlint-disable-next-line import/first -- the module under test must load after the mocks
import { InitiativesList } from "./initiatives-list";

const grow = makeInitiative("i1", {
  name: "Grow",
  state: "ACTIVE",
  lead: "u1",
  start_date: "2027-01-01",
  progress: progress({ completed: 1, started: 1 }),
});
const draft = makeInitiative("i2", { name: "Someday" });

function setup(overrides: Parameters<typeof fakeInitiativeService>[0] = {}) {
  const service = fakeInitiativeService({ list: vi.fn().mockResolvedValue([grow, draft]), ...overrides });
  mocks.store = new InitiativeStore({ service });
  render(
    <MemoryRouter>
      <InitiativesList workspaceSlug="acme" />
    </MemoryRouter>
  );
  return service;
}

describe("InitiativesList", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.role = 15;
  });

  it("shows each initiative with its state, lead and progress, linking to it", async () => {
    setup();
    const link = await screen.findByRole("link", { name: "Grow" });
    expect(link.getAttribute("href")).toContain("/acme/initiatives/i1");
    const row = within(link.closest("tr")!);
    expect(row.getByText("initiatives.state.ACTIVE")).toBeTruthy();
    expect(row.getByText("Ada")).toBeTruthy();
    expect(row.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("50");
  });

  it("filters by name as the user types", async () => {
    setup();
    await screen.findByRole("link", { name: "Grow" });
    fireEvent.change(screen.getByLabelText("initiatives.search_placeholder"), { target: { value: "some" } });
    expect(screen.queryByRole("link", { name: "Grow" })).toBeNull();
    expect(screen.getByRole("link", { name: "Someday" })).toBeTruthy();
    fireEvent.change(screen.getByLabelText("initiatives.search_placeholder"), { target: { value: "zzz" } });
    expect(screen.getByText("planning.no_match")).toBeTruthy();
  });

  it("lets members add an initiative", async () => {
    setup();
    await screen.findByRole("link", { name: "Grow" });
    fireEvent.click(screen.getByRole("button", { name: "initiatives.add" }));
    expect(await screen.findByText("initiatives.form.create_title")).toBeTruthy();
  });

  it("gives guests the list without the add button", async () => {
    mocks.role = 5;
    setup();
    await screen.findByRole("link", { name: "Grow" });
    expect(screen.queryByRole("button", { name: "initiatives.add" })).toBeNull();
  });

  it("invites the first initiative when the workspace has none, to members only", async () => {
    setup({ list: vi.fn().mockResolvedValue([]) });
    expect(await screen.findByText("initiatives.empty.title")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "initiatives.add" })).toHaveLength(2);
  });

  it("offers a retry when the list fails to load", async () => {
    const service = setup({ list: vi.fn().mockRejectedValue(new PlanningServiceError(500, {})) });
    expect(await screen.findByRole("alert")).toBeTruthy();
    service.list.mockResolvedValue([grow]);
    fireEvent.click(screen.getByRole("button", { name: "planning.retry" }));
    expect(await screen.findByRole("link", { name: "Grow" })).toBeTruthy();
  });
});
