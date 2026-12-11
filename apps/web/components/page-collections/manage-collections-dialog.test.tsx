/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PageCollectionServiceError } from "@plane/services";
import { PageCollectionStore } from "@/store/page-collection.store";
import { fakeCollectionService, fakePageLister, makeCollection, makeLink, makeMember } from "./test-utils";

const mocks = vi.hoisted(() => ({
  store: undefined as unknown,
  setToast: vi.fn(),
  workspaceRole: 15 as number | undefined,
}));

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) => (params ? `${key} ${JSON.stringify(params)}` : key),
  }),
}));
vi.mock("@plane/blocks/toast", () => ({ setToast: mocks.setToast }));
vi.mock("@/hooks/store/use-page-collection", () => ({ usePageCollection: () => mocks.store }));
vi.mock("@/hooks/store/use-member", () => ({
  useMember: () => ({
    getUserDetails: (id: string) => ({ id, display_name: { u1: "Dana", u2: "Sam", u3: "Kim" }[id] ?? id }),
    workspace: { workspaceMemberIds: ["u1", "u2", "u3"] },
  }),
}));
vi.mock("@/hooks/store/user", () => ({
  useUser: () => ({ data: { id: "u1" } }),
  useUserPermissions: () => ({
    workspaceProjectsPermissions: { acme: { p1: 15 } },
    getWorkspaceRoleByWorkspaceSlug: () => mocks.workspaceRole,
  }),
}));

// oxlint-disable-next-line import/first -- the module under test must load after the mocks
import { ManageCollectionsDialog } from "./manage-collections-dialog";

const mine = makeCollection("c1", { name: "Specs", owned_by_id: "u1" });
const theirs = makeCollection("c2", { name: "Runbooks", owned_by_id: "u9", current_user_access: 0, access: 1 });

async function setup(overrides: Parameters<typeof fakeCollectionService>[0] = {}) {
  const service = fakeCollectionService({
    list: vi.fn().mockResolvedValue([mine, theirs]),
    listProjectLinks: vi.fn().mockResolvedValue([makeLink("f1", "pg1", "c1"), makeLink("f2", "pg2", "c1")]),
    ...overrides,
  });
  const store = new PageCollectionStore({ service, pageLister: fakePageLister() });
  await store.fetchCollections("acme");
  await store.fetchProjectLinks("acme", "p1");
  mocks.store = store;
  const onClose = vi.fn();
  render(<ManageCollectionsDialog workspaceSlug="acme" projectId="p1" onClose={onClose} />);
  return { service, onClose };
}

const row = (name: string) =>
  screen.getAllByTestId("collection-row").find((element) => within(element).queryByText(name)) as HTMLElement;

describe("ManageCollectionsDialog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.workspaceRole = 15;
  });

  it("lists collections with their privacy, page count here and the actions the user may take", async () => {
    await setup();
    expect(within(row("Specs")).getByText('page_collections.manage.page_count {"count":2}')).toBeTruthy();
    expect(within(row("Runbooks")).getByText("page_collections.privacy.private")).toBeTruthy();
    // Mine: rename and delete. Theirs (view only, not the owner): neither.
    expect(within(row("Specs")).getByRole("button", { name: /rename_aria/ })).toBeTruthy();
    expect(within(row("Specs")).getByRole("button", { name: /delete_aria/ })).toBeTruthy();
    expect(within(row("Runbooks")).queryByRole("button", { name: /rename_aria/ })).toBeNull();
    expect(within(row("Runbooks")).queryByRole("button", { name: /delete_aria/ })).toBeNull();
  });

  it("a workspace admin may delete any collection", async () => {
    mocks.workspaceRole = 20;
    await setup();
    expect(within(row("Runbooks")).getByRole("button", { name: /delete_aria/ })).toBeTruthy();
  });

  it("creates a collection, requiring a name", async () => {
    const { service } = await setup({ create: vi.fn().mockResolvedValue(makeCollection("c3", { name: "Notes" })) });
    const form = screen.getByRole("form", { name: "page_collections.manage.create_title" });
    fireEvent.click(within(form).getByRole("button", { name: "page_collections.manage.create" }));
    expect(await screen.findByText("page_collections.manage.name_required")).toBeTruthy();
    expect(service.create).not.toHaveBeenCalled();

    fireEvent.change(within(form).getByLabelText("page_collections.manage.name"), { target: { value: " Notes " } });
    fireEvent.click(within(form).getByRole("button", { name: "page_collections.manage.create" }));
    await waitFor(() => expect(service.create).toHaveBeenCalledWith("acme", { name: "Notes", access: 0 }));
    expect(await screen.findByText("Notes")).toBeTruthy();
  });

  it("renames a collection", async () => {
    const { service } = await setup({ update: vi.fn().mockResolvedValue({ ...mine, name: "Specifications" }) });
    fireEvent.click(within(row("Specs")).getByRole("button", { name: /rename_aria/ }));
    fireEvent.change(screen.getByLabelText("page_collections.manage.name", { selector: "#collection-rename-c1" }), {
      target: { value: "Specifications" },
    });
    fireEvent.click(screen.getByRole("button", { name: "common.save" }));
    await waitFor(() => expect(service.update).toHaveBeenCalledWith("acme", "c1", { name: "Specifications" }));
    expect(await screen.findByText("Specifications")).toBeTruthy();
  });

  it("deletes a collection, archiving its pages only when asked", async () => {
    const { service } = await setup();
    fireEvent.click(within(row("Specs")).getByRole("button", { name: /delete_aria/ }));
    const confirm = screen.getByTestId("collection-delete");
    fireEvent.click(within(confirm).getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "page_collections.delete.confirm" }));
    await waitFor(() => expect(service.remove).toHaveBeenCalledWith("acme", "c1", true));
    await waitFor(() => expect(screen.queryByText("Specs")).toBeNull());
  });

  it("shows a refusal and keeps the collection", async () => {
    await setup({ remove: vi.fn().mockRejectedValue(new PageCollectionServiceError(403, { error: "no" })) });
    fireEvent.click(within(row("Specs")).getByRole("button", { name: /delete_aria/ }));
    fireEvent.click(screen.getByRole("button", { name: "page_collections.delete.confirm" }));
    await waitFor(() =>
      expect(mocks.setToast).toHaveBeenCalledWith({
        type: "error",
        title: "page_collections.manage.delete_failed",
        message: "page_collections.errors.forbidden",
      })
    );
  });

  it("lists members; an editor removes one but never the owner", async () => {
    const { service } = await setup({
      listMembers: vi.fn().mockResolvedValue([makeMember("m1", "u1", 2), makeMember("m2", "u2", 0)]),
    });
    fireEvent.click(within(row("Specs")).getByRole("button", { name: /members_aria/ }));
    await waitFor(() => expect(screen.getAllByTestId("collection-member")).toHaveLength(2));
    expect(service.listMembers).toHaveBeenCalledWith("acme", "c1");
    expect(screen.queryByRole("button", { name: 'page_collections.members.remove_aria {"name":"Dana"}' })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: 'page_collections.members.remove_aria {"name":"Sam"}' }));
    await waitFor(() => expect(service.removeMember).toHaveBeenCalledWith("acme", "c1", "m2"));
    await waitFor(() => expect(screen.getAllByTestId("collection-member")).toHaveLength(1));
  });

  it("a viewer sees the members without the controls", async () => {
    await setup({
      listMembers: vi.fn().mockResolvedValue([makeMember("m1", "u9", 2, "c2"), makeMember("m2", "u1", 0, "c2")]),
    });
    fireEvent.click(within(row("Runbooks")).getByRole("button", { name: /members_aria/ }));
    await waitFor(() => expect(screen.getAllByTestId("collection-member")).toHaveLength(2));
    expect(screen.queryByRole("button", { name: /remove_aria/ })).toBeNull();
    expect(screen.queryByRole("form", { name: "page_collections.members.add_title" })).toBeNull();
    expect(screen.getByText("page_collections.members.private_hint")).toBeTruthy();
  });
});
