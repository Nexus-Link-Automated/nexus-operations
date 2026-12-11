/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PageCollectionServiceError } from "@plane/services";
import { PageCollectionStore } from "@/store/page-collection.store";
import { fakeCollectionService, fakePageLister, makePage, makePageLink } from "./test-utils";

const mocks = vi.hoisted(() => ({
  store: undefined as unknown,
  setToast: vi.fn(),
  projectRole: 15 as number | undefined,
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
    getWorkspaceRoleByWorkspaceSlug: () => 15,
  }),
}));

// oxlint-disable-next-line import/first -- the module under test must load after the mocks
import { WorkItemPagesPanel } from "./work-item-pages-panel";

const runbook = makePageLink("l1", "pg1", { name: "Runbook" });
const wiki = makePageLink("l2", "pg9", { name: "Handbook", is_global: true });

function setup(overrides: Parameters<typeof fakeCollectionService>[0] = {}, pages = [makePage("pg1", "Runbook")]) {
  const service = fakeCollectionService({
    listWorkItemPages: vi.fn().mockResolvedValue([runbook, wiki]),
    ...overrides,
  });
  const lister = fakePageLister(pages);
  mocks.store = new PageCollectionStore({ service, pageLister: lister });
  render(
    <MemoryRouter>
      <WorkItemPagesPanel workspaceSlug="acme" projectId="p1" issueId="w1" />
    </MemoryRouter>
  );
  return { service, lister };
}

describe("WorkItemPagesPanel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.projectRole = 15;
  });

  it("lists linked pages: a project page opens, a workspace page is named", async () => {
    const { service } = setup();
    const link = await screen.findByRole("link", { name: "Runbook" });
    expect(link.getAttribute("href")).toContain("/acme/projects/p1/pages/pg1");
    expect(screen.getByText("Handbook")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Handbook" })).toBeNull();
    expect(screen.getByText("work_item_pages.workspace_page")).toBeTruthy();
    expect(service.listWorkItemPages).toHaveBeenCalledWith("acme", "p1", "w1");
  });

  it("links one of the project's pages, leaving out those already linked", async () => {
    const linked = makePageLink("l3", "pg2", { name: "Design notes" });
    const { service, lister } = setup({ linkWorkItemPage: vi.fn().mockResolvedValue(linked) }, [
      makePage("pg1", "Runbook"),
      makePage("pg2", "Design notes"),
      makePage("pg3", "Retro"),
    ]);
    await screen.findByRole("link", { name: "Runbook" });
    fireEvent.click(screen.getByRole("button", { name: "work_item_pages.add" }));
    await waitFor(() => expect(lister.fetchAll).toHaveBeenCalledWith("acme", "p1"));
    expect(await screen.findByRole("button", { name: "Retro" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Runbook" })).toBeNull();

    fireEvent.change(screen.getByLabelText("work_item_pages.search_placeholder"), { target: { value: "design" } });
    expect(screen.queryByRole("button", { name: "Retro" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Design notes" }));
    await waitFor(() => expect(service.linkWorkItemPage).toHaveBeenCalledWith("acme", "p1", "w1", "pg2"));
    expect(await screen.findByRole("link", { name: "Design notes" })).toBeTruthy();
  });

  it("unlinks a page, and keeps it when the API refuses", async () => {
    const { service } = setup({
      unlinkWorkItemPage: vi
        .fn()
        .mockRejectedValueOnce(new PageCollectionServiceError(403, { detail: "no" }))
        .mockResolvedValue(undefined),
    });
    await screen.findByRole("link", { name: "Runbook" });
    const unlink = screen.getByRole("button", { name: 'work_item_pages.unlink_aria {"name":"Runbook"}' });
    fireEvent.click(unlink);
    await waitFor(() =>
      expect(mocks.setToast).toHaveBeenCalledWith({
        type: "error",
        title: "work_item_pages.unlink_failed",
        message: "page_collections.errors.forbidden",
      })
    );
    expect(screen.getByRole("link", { name: "Runbook" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: 'work_item_pages.unlink_aria {"name":"Runbook"}' }));
    await waitFor(() => expect(screen.queryByRole("link", { name: "Runbook" })).toBeNull());
    expect(service.unlinkWorkItemPage).toHaveBeenLastCalledWith("acme", "p1", "w1", "l1");
  });

  it("guests see the links without the actions", async () => {
    mocks.projectRole = 5;
    setup();
    await screen.findByRole("link", { name: "Runbook" });
    expect(screen.queryByRole("button", { name: "work_item_pages.add" })).toBeNull();
    expect(screen.queryByRole("button", { name: /unlink_aria/ })).toBeNull();
  });

  it("says when nothing is linked", async () => {
    setup({ listWorkItemPages: vi.fn().mockResolvedValue([]) });
    expect(await screen.findByText("work_item_pages.empty")).toBeTruthy();
  });
});
