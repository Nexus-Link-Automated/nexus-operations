/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { describe, expect, it, vi } from "vitest";
import { WorkspaceSearchService, WorkspaceSearchServiceError, searchQueryParams } from "./workspace-search.service";

type TSpied = { get: () => Promise<unknown>; post: () => Promise<unknown> };

function service() {
  const search = new WorkspaceSearchService("http://api");
  const get = vi.spyOn(search as unknown as TSpied, "get");
  const post = vi.spyOn(search as unknown as TSpied, "post");
  return { search, get, post };
}

describe("WorkspaceSearchService", () => {
  it("searches the session route with the filters as query parameters", async () => {
    const { search, get } = service();
    get.mockResolvedValue({ data: { results: [], has_more: false, next_cursor: null, mode: "fulltext" } });

    await search.search("acme", { q: "login", type: ["work_item", "page"], include_archived: true, cursor: "20" });

    expect(get).toHaveBeenCalledWith("/api/workspaces/acme/workspace-search/", {
      params: { q: "login", type: "work_item,page", include_archived: "true", cursor: "20" },
    });
  });

  it("leaves empty filters out", () => {
    expect(searchQueryParams({ q: "x", type: [], state_group: [], include_archived: false })).toEqual({ q: "x" });
    expect(
      searchQueryParams({
        q: "x",
        project: "p1",
        state_group: ["started", "completed"],
        since: "2026-01-01",
        limit: 5,
        counts: true,
      })
    ).toEqual({
      q: "x",
      project: "p1",
      state_group: "started,completed",
      since: "2026-01-01",
      limit: "5",
      counts: "true",
    });
  });

  it("asks with the question and optional filters", async () => {
    const { search, post } = service();
    post.mockResolvedValue({ data: { answer: "Yes [1].", answered: true, citations: [], sources: [] } });

    expect((await search.ask("acme", "is it fixed?", { type: ["page"] })).answer).toBe("Yes [1].");
    expect(post).toHaveBeenCalledWith("/api/workspaces/acme/workspace-search/ask/", {
      question: "is it fixed?",
      type: "page",
    });
  });

  it("reads the status", async () => {
    const { search, get } = service();
    get.mockResolvedValue({ data: { ask_enabled: false, mode: "fulltext" } });
    expect((await search.status("acme")).ask_enabled).toBe(false);
    expect(get).toHaveBeenCalledWith("/api/workspaces/acme/workspace-search/status/");
  });

  it("throws refusals with their code", async () => {
    const { search, post } = service();
    post.mockRejectedValue({
      response: { status: 409, data: { error: "Ask needs an AI provider.", code: "ASK_NOT_CONFIGURED" } },
    });

    const error = await search.ask("acme", "anything?").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(WorkspaceSearchServiceError);
    expect(error).toMatchObject({ status: 409, code: "ASK_NOT_CONFIGURED", message: "Ask needs an AI provider." });
  });

  it("names field errors and network failures", async () => {
    const { search, get } = service();
    get.mockRejectedValue({
      response: { status: 400, data: { error: "The request is not valid.", errors: { q: ["Too short"] } } },
    });
    const invalid = (await search.search("acme", { q: "x" }).catch((e: unknown) => e)) as WorkspaceSearchServiceError;
    expect(invalid.fieldErrors).toEqual({ q: ["Too short"] });
    get.mockRejectedValue(new Error("offline"));
    const offline = (await search.search("acme", { q: "xy" }).catch((e: unknown) => e)) as WorkspaceSearchServiceError;
    expect(offline.status).toBe(0);
    expect(offline.message).toBe("Search request failed (network error)");
  });
});
