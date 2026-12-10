/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { action, makeObservable, observable, runInAction } from "mobx";
import { WorkspaceSearchService, WorkspaceSearchServiceError } from "@plane/services";
import type {
  TWorkspaceAskResponse,
  TWorkspaceSearchCounts,
  TWorkspaceSearchFilters,
  TWorkspaceSearchMode,
  TWorkspaceSearchResult,
  TWorkspaceSearchStatus,
} from "@plane/types";

export const WORKSPACE_SEARCH_MIN_LENGTH = 2;
export const WORKSPACE_SEARCH_MAX_LENGTH = 200;
export const WORKSPACE_ASK_MIN_LENGTH = 3;
export const WORKSPACE_ASK_MAX_LENGTH = 500;
export const WORKSPACE_SEARCH_PAGE_SIZE = 20;

/** The REST calls the store makes. `WorkspaceSearchService` in the app; a fake in tests. */
export type TWorkspaceSearchStoreService = Pick<WorkspaceSearchService, "search" | "ask" | "status">;

export type TWorkspaceSearchState = {
  workspaceSlug: string;
  query: string;
  filters: TWorkspaceSearchFilters;
  results: TWorkspaceSearchResult[];
  counts: TWorkspaceSearchCounts | null;
  mode: TWorkspaceSearchMode;
  hasMore: boolean;
  nextCursor: string | null;
  loading: boolean;
  loadingMore: boolean;
  /** "rate_limited", "invalid" or "failed" when the last request failed. */
  error: string | null;
};

export type TWorkspaceAskState = {
  workspaceSlug: string;
  question: string;
  asking: boolean;
  answer: TWorkspaceAskResponse | null;
  /** "not_configured", "rate_limited", "provider" or "failed". */
  error: string | null;
};

const errorKind = (error: unknown, fallback = "failed") => {
  if (!(error instanceof WorkspaceSearchServiceError)) return fallback;
  if (error.status === 429) return "rate_limited";
  if (error.code === "ASK_NOT_CONFIGURED") return "not_configured";
  if (error.code === "ASK_PROVIDER_ERROR") return "provider";
  if (error.status === 400) return "invalid";
  return fallback;
};

export interface IWorkspaceSearchStore {
  /** The latest search, or null before the first one. */
  search: TWorkspaceSearchState | null;
  /** The latest question asked on the page. Never kept across workspaces or sign-outs. */
  ask: TWorkspaceAskState | null;
  /** Workspace slug → what search can do there. */
  statusMap: Record<string, TWorkspaceSearchStatus>;
  runSearch: (workspaceSlug: string, query: string, filters?: TWorkspaceSearchFilters) => Promise<void>;
  loadMore: () => Promise<void>;
  clearSearch: () => void;
  fetchStatus: (workspaceSlug: string) => Promise<TWorkspaceSearchStatus | undefined>;
  askQuestion: (workspaceSlug: string, question: string, filters?: TWorkspaceSearchFilters) => Promise<void>;
  clearAsk: () => void;
}

/**
 * The search page's state: the latest search and its pages of results, and the latest question. A request answered
 * after a newer one was sent is dropped.
 */
export class WorkspaceSearchStore implements IWorkspaceSearchStore {
  search: TWorkspaceSearchState | null = null;
  ask: TWorkspaceAskState | null = null;
  statusMap: Record<string, TWorkspaceSearchStatus> = {};

  private service: TWorkspaceSearchStoreService;
  private searchRequest = 0;
  private askRequest = 0;

  constructor(options: { service?: TWorkspaceSearchStoreService } = {}) {
    makeObservable(this, {
      search: observable,
      ask: observable,
      statusMap: observable,
      runSearch: action,
      loadMore: action,
      clearSearch: action,
      fetchStatus: action,
      askQuestion: action,
      clearAsk: action,
    });
    this.service = options.service ?? new WorkspaceSearchService();
  }

  runSearch = async (workspaceSlug: string, query: string, filters: TWorkspaceSearchFilters = {}) => {
    const q = query.trim();
    if (q.length < WORKSPACE_SEARCH_MIN_LENGTH) {
      this.clearSearch();
      return;
    }
    const request = ++this.searchRequest;
    this.search = {
      workspaceSlug,
      query: q,
      filters,
      results: [],
      counts: this.search?.workspaceSlug === workspaceSlug && this.search.query === q ? this.search.counts : null,
      mode: "fulltext",
      hasMore: false,
      nextCursor: null,
      loading: true,
      loadingMore: false,
      error: null,
    };
    try {
      const page = await this.service.search(workspaceSlug, {
        q,
        ...filters,
        limit: WORKSPACE_SEARCH_PAGE_SIZE,
        counts: true,
      });
      runInAction(() => {
        if (request !== this.searchRequest || !this.search) return;
        this.search.results = page.results;
        this.search.counts = page.counts ?? null;
        this.search.mode = page.mode;
        this.search.hasMore = page.has_more;
        this.search.nextCursor = page.next_cursor;
        this.search.loading = false;
      });
    } catch (error) {
      runInAction(() => {
        if (request !== this.searchRequest || !this.search) return;
        this.search.loading = false;
        this.search.error = errorKind(error);
      });
    }
  };

  loadMore = async () => {
    const current = this.search;
    if (!current || !current.hasMore || !current.nextCursor || current.loadingMore) return;
    const request = this.searchRequest;
    current.loadingMore = true;
    current.error = null;
    try {
      const page = await this.service.search(current.workspaceSlug, {
        q: current.query,
        ...current.filters,
        cursor: current.nextCursor,
        limit: WORKSPACE_SEARCH_PAGE_SIZE,
      });
      runInAction(() => {
        if (request !== this.searchRequest || !this.search) return;
        const seen = new Set(this.search.results.map((result) => `${result.type}:${result.id}`));
        this.search.results.push(...page.results.filter((result) => !seen.has(`${result.type}:${result.id}`)));
        this.search.hasMore = page.has_more;
        this.search.nextCursor = page.next_cursor;
        this.search.loadingMore = false;
      });
    } catch (error) {
      runInAction(() => {
        if (request !== this.searchRequest || !this.search) return;
        this.search.loadingMore = false;
        this.search.error = errorKind(error);
      });
    }
  };

  clearSearch = () => {
    this.searchRequest++;
    this.search = null;
  };

  fetchStatus = async (workspaceSlug: string) => {
    try {
      const status = await this.service.status(workspaceSlug);
      runInAction(() => {
        this.statusMap[workspaceSlug] = status;
      });
      return status;
    } catch {
      return undefined;
    }
  };

  askQuestion = async (workspaceSlug: string, question: string, filters: TWorkspaceSearchFilters = {}) => {
    const text = question.trim();
    if (text.length < WORKSPACE_ASK_MIN_LENGTH) return;
    const request = ++this.askRequest;
    this.ask = { workspaceSlug, question: text, asking: true, answer: null, error: null };
    try {
      const answer = await this.service.ask(workspaceSlug, text, { type: filters.type, project: filters.project });
      runInAction(() => {
        if (request !== this.askRequest || !this.ask) return;
        this.ask.answer = answer;
        this.ask.asking = false;
      });
    } catch (error) {
      runInAction(() => {
        if (request !== this.askRequest || !this.ask) return;
        this.ask.asking = false;
        this.ask.error = errorKind(error);
      });
    }
  };

  clearAsk = () => {
    this.askRequest++;
    this.ask = null;
  };
}
