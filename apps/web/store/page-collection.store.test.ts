/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { describe, expect, it, vi } from "vitest";
import { PageCollectionServiceError } from "@plane/services";
import {
  fakeCollectionService,
  fakePageLister,
  makeCollection,
  makeLink,
  makeMember,
  makePage,
  makePageLink,
} from "@/components/page-collections/test-utils";
import { PageCollectionStore } from "./page-collection.store";

describe("PageCollectionStore", () => {
  it("creates, renames and deletes collections", async () => {
    const service = fakeCollectionService({
      list: vi.fn().mockResolvedValue([makeCollection("c1")]),
      create: vi.fn().mockResolvedValue(makeCollection("c2", { name: "Specs", access: 1 })),
      update: vi.fn().mockResolvedValue(makeCollection("c1", { name: "Docs" })),
    });
    const store = new PageCollectionStore({ service, pageLister: fakePageLister() });
    await store.fetchCollections("acme");
    await store.createCollection("acme", { name: "Specs", access: 1 });
    expect(service.create).toHaveBeenCalledWith("acme", { name: "Specs", access: 1 });
    await store.renameCollection("acme", "c1", "Docs");
    expect(service.update).toHaveBeenCalledWith("acme", "c1", { name: "Docs" });
    expect(store.getCollections("acme")?.map((row) => row.name)).toEqual(["Docs", "Specs"]);
    expect(store.getCollection("acme", "c2")?.access).toBe(1);

    store.setFilter("p1", "c2");
    store.projectLinksMap.p1 = [makeLink("f1", "pg1", "c2"), makeLink("f2", "pg2", "c1")];
    await store.removeCollection("acme", "c2", false);
    expect(service.remove).toHaveBeenCalledWith("acme", "c2", false);
    expect(store.getCollections("acme")?.map((row) => row.id)).toEqual(["c1"]);
    // Its filings and any filter on it go with it.
    expect(store.projectLinksMap.p1.map((link) => link.id)).toEqual(["f2"]);
    expect(store.getFilter("p1")).toBeNull();
  });

  it("filters a project's pages by the chosen collection", async () => {
    const service = fakeCollectionService({
      listProjectLinks: vi.fn().mockResolvedValue([makeLink("f1", "pg1", "c1"), makeLink("f2", "pg2", "c2")]),
    });
    const store = new PageCollectionStore({ service, pageLister: fakePageLister() });
    const pages = ["pg1", "pg2", "pg3"];
    store.setFilter("p1", "c1");
    // Until the filings are known nothing is hidden.
    expect(store.filterPageIds("p1", pages)).toEqual(pages);
    await store.fetchProjectLinks("acme", "p1");
    expect(service.listProjectLinks).toHaveBeenCalledWith("acme", "p1");
    expect(store.filterPageIds("p1", pages)).toEqual(["pg1"]);
    expect(store.getPageLink("p1", "pg2")?.collection).toBe("c2");
    store.setFilter("p1", null);
    expect(store.filterPageIds("p1", pages)).toEqual(pages);
    expect(store.filterPageIds("other", pages)).toEqual(pages);
  });

  it("files, moves and unfiles a page, then reloads the filings", async () => {
    const service = fakeCollectionService({
      listProjectLinks: vi
        .fn()
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([makeLink("f1", "pg1", "c1")])
        .mockResolvedValueOnce([makeLink("f1", "pg1", "c2")])
        .mockResolvedValueOnce([]),
      movePage: vi.fn().mockResolvedValue(makeLink("f1", "pg1", "c2")),
    });
    const store = new PageCollectionStore({ service, pageLister: fakePageLister() });
    await store.fetchProjectLinks("acme", "p1");

    await store.setPageCollection("acme", "p1", "pg1", "c1");
    expect(service.addPages).toHaveBeenCalledWith("acme", "c1", ["pg1"]);
    expect(store.getPageLink("p1", "pg1")?.collection).toBe("c1");

    await store.setPageCollection("acme", "p1", "pg1", "c2");
    expect(service.movePage).toHaveBeenCalledWith("acme", "c1", "f1", "c2");
    expect(store.getPageLink("p1", "pg1")?.collection).toBe("c2");

    await store.setPageCollection("acme", "p1", "pg1", null);
    expect(service.removePage).toHaveBeenCalledWith("acme", "c2", "f1");
    expect(store.getPageLink("p1", "pg1")).toBeUndefined();

    // Nothing to do: no calls.
    service.addPages.mockClear();
    await store.setPageCollection("acme", "p1", "pg1", null);
    expect(service.addPages).not.toHaveBeenCalled();
    expect(service.listProjectLinks).toHaveBeenCalledTimes(4);
  });

  it("keeps the filings when filing is refused", async () => {
    const service = fakeCollectionService({
      listProjectLinks: vi.fn().mockResolvedValue([]),
      addPages: vi.fn().mockRejectedValue(new PageCollectionServiceError(403, { code: "NOT_PROJECT_MEMBER" })),
    });
    const store = new PageCollectionStore({ service, pageLister: fakePageLister() });
    await store.fetchProjectLinks("acme", "p1");
    await expect(store.setPageCollection("acme", "p1", "pg1", "c1")).rejects.toMatchObject({
      code: "NOT_PROJECT_MEMBER",
    });
    expect(service.listProjectLinks).toHaveBeenCalledTimes(1);
  });

  it("manages members", async () => {
    const service = fakeCollectionService({
      listMembers: vi.fn().mockResolvedValue([makeMember("m1", "u1", 2)]),
      addMember: vi.fn().mockResolvedValue(makeMember("m2", "u2", 0)),
      updateMember: vi.fn().mockResolvedValue(makeMember("m2", "u2", 1)),
    });
    const store = new PageCollectionStore({ service, pageLister: fakePageLister() });
    await store.fetchMembers("acme", "c1");
    await store.addMember("acme", "c1", "u2", 0);
    expect(service.addMember).toHaveBeenCalledWith("acme", "c1", "u2", 0);
    await store.updateMember("acme", "c1", "m2", 1);
    expect(store.membersMap.c1.map((row) => [row.member, row.access])).toEqual([
      ["u1", 2],
      ["u2", 1],
    ]);
    await store.removeMember("acme", "c1", "m2");
    expect(service.removeMember).toHaveBeenCalledWith("acme", "c1", "m2");
    expect(store.membersMap.c1.map((row) => row.id)).toEqual(["m1"]);
  });

  it("links and unlinks a work item's pages, without duplicates", async () => {
    const link = makePageLink("l2", "pg2");
    const service = fakeCollectionService({
      listWorkItemPages: vi.fn().mockResolvedValue([makePageLink("l1", "pg1")]),
      linkWorkItemPage: vi.fn().mockResolvedValue(link),
    });
    const store = new PageCollectionStore({ service, pageLister: fakePageLister() });
    await store.fetchWorkItemPages("acme", "p1", "w1");
    await store.linkWorkItemPage("acme", "p1", "w1", "pg2");
    // Linking again answers with the same link (the API is idempotent).
    await store.linkWorkItemPage("acme", "p1", "w1", "pg2");
    expect(store.workItemPagesMap.w1.map((row) => row.id)).toEqual(["l2", "l1"]);
    await store.unlinkWorkItemPage("acme", "p1", "w1", "l1");
    expect(service.unlinkWorkItemPage).toHaveBeenCalledWith("acme", "p1", "w1", "l1");
    expect(store.workItemPagesMap.w1.map((row) => row.id)).toEqual(["l2"]);
  });

  it("offers the project's live pages to link, by name", async () => {
    const lister = fakePageLister([
      makePage("b", "Beta"),
      makePage("a", "Alpha"),
      makePage("x", "Old", { archived_at: "2026-12-01" }),
    ]);
    const store = new PageCollectionStore({ service: fakeCollectionService(), pageLister: lister });
    const pages = await store.fetchLinkablePages("acme", "p1");
    expect(lister.fetchAll).toHaveBeenCalledWith("acme", "p1");
    expect(pages.map((page) => page.id)).toEqual(["a", "b"]);
  });
});
