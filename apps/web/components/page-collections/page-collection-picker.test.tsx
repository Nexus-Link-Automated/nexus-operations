/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PageCollectionStore } from "@/store/page-collection.store";
import { fakeCollectionService, fakePageLister, makeCollection, makeLink } from "./test-utils";

const mocks = vi.hoisted(() => ({
  store: undefined as unknown,
  setToast: vi.fn(),
  projectRole: 15 as number | undefined,
  workspaceRole: 15 as number | undefined,
}));

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) => (params ? `${key} ${JSON.stringify(params)}` : key),
  }),
}));
vi.mock("@plane/blocks/toast", () => ({ setToast: mocks.setToast }));
vi.mock("@/hooks/store/use-page-collection", () => ({ usePageCollection: () => mocks.store }));
vi.mock("@/hooks/store/user", () => ({
  useUserPermissions: () => ({
    workspaceProjectsPermissions: { acme: { p1: mocks.projectRole } },
    getWorkspaceRoleByWorkspaceSlug: () => mocks.workspaceRole,
  }),
}));

// oxlint-disable-next-line import/first -- the module under test must load after the mocks
import { PageCollectionPicker } from "./page-collection-picker";

const specs = makeCollection("c1", { name: "Specs" });
const secret = makeCollection("c2", { name: "Secret", access: 1, current_user_access: 0 });

async function setup(links = [makeLink("f1", "pg1", "c1")], overrides = {}) {
  const service = fakeCollectionService({
    list: vi.fn().mockResolvedValue([specs, secret]),
    listProjectLinks: vi.fn().mockResolvedValue(links),
    ...overrides,
  });
  const store = new PageCollectionStore({ service, pageLister: fakePageLister() });
  await store.fetchCollections("acme");
  await store.fetchProjectLinks("acme", "p1");
  service.listProjectLinks.mockResolvedValue([makeLink("f1", "pg1", "c1")]);
  mocks.store = store;
  render(<PageCollectionPicker workspaceSlug="acme" projectId="p1" pageId="pg1" />);
  return service;
}

describe("PageCollectionPicker", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.projectRole = 15;
    mocks.workspaceRole = 15;
  });

  it("files an unfiled page in a collection the user can edit", async () => {
    const service = await setup([]);
    fireEvent.click(
      screen.getByRole("button", { name: 'page_collections.picker.aria {"name":"page_collections.picker.none"}' })
    );
    // Only collections the user can edit are offered.
    expect(screen.queryByRole("menuitemradio", { name: "Secret" })).toBeNull();
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "Specs" }));
    await waitFor(() => expect(service.addPages).toHaveBeenCalledWith("acme", "c1", ["pg1"]));
    await waitFor(() =>
      expect(mocks.setToast).toHaveBeenCalledWith({
        type: "success",
        title: 'page_collections.picker.moved {"name":"Specs"}',
      })
    );
  });

  it("takes a page out of its collection", async () => {
    const service = await setup();
    fireEvent.click(screen.getByRole("button", { name: 'page_collections.picker.aria {"name":"Specs"}' }));
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "page_collections.picker.remove" }));
    await waitFor(() => expect(service.removePage).toHaveBeenCalledWith("acme", "c1", "f1"));
  });

  it("shows the collection only, to a project guest", async () => {
    mocks.projectRole = 5;
    await setup();
    expect(screen.getByTestId("page-collection-badge").textContent).toContain("Specs");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("shows nothing for an unfiled page the user cannot file, and nothing to workspace guests", async () => {
    mocks.projectRole = 5;
    await setup([]);
    expect(screen.queryByTestId("page-collection-badge")).toBeNull();
  });

  it("is hidden from workspace guests", async () => {
    mocks.workspaceRole = 5;
    await setup();
    expect(screen.queryByTestId("page-collection-badge")).toBeNull();
  });
});
