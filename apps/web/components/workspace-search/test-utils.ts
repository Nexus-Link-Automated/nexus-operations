/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { vi } from "vitest";
import type { TWorkspaceSearchResponse, TWorkspaceSearchResult } from "@plane/types";
import type { TWorkspaceSearchStoreService } from "@/store/workspace-search.store";

export function makeResult(id: string, overrides: Partial<TWorkspaceSearchResult> = {}): TWorkspaceSearchResult {
  return {
    type: "work_item",
    id,
    title: `Item ${id}`,
    title_highlight: [{ text: `Item ${id}`, match: false }],
    snippet: [
      { text: "the ", match: false },
      { text: "login", match: true },
      { text: " page", match: false },
    ],
    matched_in: "description",
    project: { id: "p1", identifier: "APP", name: "App" },
    work_item: {
      identifier: `APP-${id}`,
      sequence_id: 1,
      state: { id: "s1", name: "Todo", group: "unstarted", color: "#ccc" },
      archived: false,
      comment_id: null,
    },
    url: `/acme/browse/APP-${id}/`,
    web_url: null,
    updated_at: "2026-12-01T10:00:00Z",
    score: 0.5,
    ...overrides,
  };
}

export function makePage(results: TWorkspaceSearchResult[], overrides: Partial<TWorkspaceSearchResponse> = {}) {
  return {
    query: "login",
    results,
    has_more: false,
    next_cursor: null,
    mode: "fulltext" as const,
    counts: { work_item: results.length, page: 0, message: 0 },
    ...overrides,
  };
}

export function fakeSearchService(overrides: Partial<Record<keyof TWorkspaceSearchStoreService, unknown>> = {}) {
  return {
    search: vi.fn().mockResolvedValue(makePage([])),
    ask: vi.fn().mockResolvedValue({ answer: "", answered: false, citations: [], sources: [] }),
    status: vi.fn().mockResolvedValue({ ask_enabled: true, ask_disabled_reason: null, mode: "fulltext", types: [] }),
    ...overrides,
  } as unknown as TWorkspaceSearchStoreService & Record<keyof TWorkspaceSearchStoreService, ReturnType<typeof vi.fn>>;
}
