/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { describe, expect, it, vi } from "vitest";
import { PageCollectionService, PageCollectionServiceError } from "./page-collection.service";

type TSpied = {
  get: () => Promise<unknown>;
  post: () => Promise<unknown>;
  patch: () => Promise<unknown>;
  delete: () => Promise<unknown>;
};

function service() {
  const collections = new PageCollectionService("http://api");
  const spied = collections as unknown as TSpied;
  return {
    collections,
    get: vi.spyOn(spied, "get"),
    post: vi.spyOn(spied, "post"),
    patch: vi.spyOn(spied, "patch"),
    del: vi.spyOn(spied, "delete"),
  };
}

const BASE = "/api/workspaces/acme/collections/";

describe("PageCollectionService", () => {
  it("manages collections and their members on the session routes", async () => {
    const { collections, get, post, patch, del } = service();
    get.mockResolvedValue({ data: [{ id: "c1" }] });
    post.mockResolvedValue({ data: { id: "c2" } });
    patch.mockResolvedValue({ data: { id: "c2", name: "Docs" } });
    del.mockResolvedValue({ data: undefined });

    expect(await collections.list("acme")).toEqual([{ id: "c1" }]);
    expect(get).toHaveBeenLastCalledWith(BASE);
    await collections.create("acme", { name: "Specs", access: 1 });
    expect(post).toHaveBeenLastCalledWith(BASE, { name: "Specs", access: 1 });
    await collections.update("acme", "c2", { name: "Docs" });
    expect(patch).toHaveBeenLastCalledWith(`${BASE}c2/`, { name: "Docs" });
    await collections.remove("acme", "c2", false);
    expect(del).toHaveBeenLastCalledWith(`${BASE}c2/`, undefined, { params: { archive_pages: "false" } });
    await collections.remove("acme", "c2", true);
    expect(del).toHaveBeenLastCalledWith(`${BASE}c2/`, undefined, { params: { archive_pages: "true" } });

    await collections.listMembers("acme", "c1");
    expect(get).toHaveBeenLastCalledWith(`${BASE}c1/members/`);
    await collections.addMember("acme", "c1", "u1", 2);
    expect(post).toHaveBeenLastCalledWith(`${BASE}c1/members/`, { member: "u1", access: 2 });
    await collections.updateMember("acme", "c1", "m1", 0);
    expect(patch).toHaveBeenLastCalledWith(`${BASE}c1/members/m1/`, { access: 0 });
    await collections.removeMember("acme", "c1", "m1");
    expect(del).toHaveBeenLastCalledWith(`${BASE}c1/members/m1/`);
  });

  it("files, moves and removes project pages", async () => {
    const { collections, get, post, patch, del } = service();
    get.mockResolvedValue({ data: [] });
    post.mockResolvedValue({ data: [{ id: "f1" }] });
    patch.mockResolvedValue({ data: { id: "f1", collection: "c2" } });
    del.mockResolvedValue({ data: undefined });

    await collections.listProjectLinks("acme", "p1");
    expect(get).toHaveBeenLastCalledWith("/api/workspaces/acme/projects/p1/page-collections/");
    await collections.searchProjectPages("acme", "c1", "p1", "  run ");
    expect(get).toHaveBeenLastCalledWith(`${BASE}c1/pages-search/`, { params: { project_id: "p1", search: "run" } });
    await collections.searchProjectPages("acme", "c1", "p1");
    expect(get).toHaveBeenLastCalledWith(`${BASE}c1/pages-search/`, { params: { project_id: "p1" } });
    expect(await collections.addPages("acme", "c1", ["pg1"])).toEqual([{ id: "f1" }]);
    expect(post).toHaveBeenLastCalledWith(`${BASE}c1/pages/`, { page_ids: ["pg1"] });
    await collections.movePage("acme", "c1", "f1", "c2");
    expect(patch).toHaveBeenLastCalledWith(`${BASE}c1/pages/f1/`, { collection: "c2" });
    await collections.removePage("acme", "c2", "f1");
    expect(del).toHaveBeenLastCalledWith(`${BASE}c2/pages/f1/`);
  });

  it("reads every page of a work item's links, then links and unlinks", async () => {
    const { collections, get, post, del } = service();
    const url = "/api/workspaces/acme/projects/p1/work-items/w1/pages/";
    get
      .mockResolvedValueOnce({ data: { results: [{ id: "l1" }], next_page_results: true } })
      .mockResolvedValueOnce({ data: { results: [{ id: "l2" }], next_page_results: false } });
    expect(await collections.listWorkItemPages("acme", "p1", "w1")).toEqual([{ id: "l1" }, { id: "l2" }]);
    expect(get).toHaveBeenNthCalledWith(1, url, { params: { per_page: 100, cursor: "100:0:0" } });
    expect(get).toHaveBeenNthCalledWith(2, url, { params: { per_page: 100, cursor: "100:1:0" } });

    post.mockResolvedValue({ data: { id: "l3" } });
    await collections.linkWorkItemPage("acme", "p1", "w1", "pg1");
    expect(post).toHaveBeenLastCalledWith(url, { page_id: "pg1" });
    del.mockResolvedValue({ data: undefined });
    await collections.unlinkWorkItemPage("acme", "p1", "w1", "l3");
    expect(del).toHaveBeenLastCalledWith(`${url}l3/`);
  });

  it("turns a refusal into a PageCollectionServiceError with its code", async () => {
    const { collections, post } = service();
    post.mockRejectedValue({
      response: {
        status: 403,
        data: { error: "Filing a project page takes a member role.", code: "NOT_PROJECT_MEMBER" },
      },
    });
    const error = await collections.addPages("acme", "c1", ["pg1"]).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(PageCollectionServiceError);
    expect((error as PageCollectionServiceError).code).toBe("NOT_PROJECT_MEMBER");
    expect((error as PageCollectionServiceError).status).toBe(403);
    expect((error as PageCollectionServiceError).message).toBe("Filing a project page takes a member role.");

    post.mockRejectedValue({ response: { status: 500, data: "<html>" } });
    const failed = await collections.create("acme", { name: "x" }).catch((caught: unknown) => caught);
    expect((failed as PageCollectionServiceError).code).toBeNull();
    expect((failed as PageCollectionServiceError).message).toContain("500");
  });
});
