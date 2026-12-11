/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

/** Search across the workspace and "ask the workspace" (`/api/workspaces/:slug/workspace-search/`). */

export type TWorkspaceSearchType = "work_item" | "page" | "message";

export type TWorkspaceSearchMode = "fulltext" | "hybrid";

/** A piece of a snippet or title; `match` pieces are the words that matched. Always plain text, never HTML. */
export type TSearchSnippetSegment = { text: string; match: boolean };

export type TWorkspaceSearchProject = { id: string; identifier: string; name: string };

export type TWorkspaceSearchResult = {
  type: TWorkspaceSearchType;
  id: string;
  title: string;
  title_highlight: TSearchSnippetSegment[];
  snippet: TSearchSnippetSegment[];
  matched_in: "title" | "description" | "comment" | "content" | "message";
  project: TWorkspaceSearchProject | null;
  work_item?: {
    identifier: string;
    sequence_id: number;
    state: { id: string; name: string; group: string; color: string } | null;
    archived: boolean;
    comment_id: string | null;
  };
  page?: { access: "public" | "private"; archived: boolean };
  message?: {
    channel_id: string;
    channel_name: string;
    channel_kind: string;
    parent_id: string | null;
    sender: { id: string; display_name: string } | null;
    sender_agent: string | null;
  };
  /** A path in the web app, e.g. `/acme/browse/APP-12/`. */
  url: string | null;
  web_url: string | null;
  updated_at: string;
  score: number;
};

export type TWorkspaceSearchCounts = Record<TWorkspaceSearchType, number>;

export type TWorkspaceSearchResponse = {
  query: string;
  results: TWorkspaceSearchResult[];
  has_more: boolean;
  next_cursor: string | null;
  mode: TWorkspaceSearchMode;
  /** Up to 100 per type; 101 means more. Only when asked for. */
  counts?: TWorkspaceSearchCounts;
};

export type TWorkspaceSearchFilters = {
  type?: TWorkspaceSearchType[];
  project?: string;
  state_group?: string[];
  since?: string;
  until?: string;
  include_archived?: boolean;
};

export type TWorkspaceSearchParams = TWorkspaceSearchFilters & {
  q: string;
  cursor?: string;
  limit?: number;
  counts?: boolean;
};

export type TWorkspaceAskCitation = {
  n: number;
  type: TWorkspaceSearchType;
  id: string;
  title: string;
  url: string | null;
  web_url: string | null;
  project: TWorkspaceSearchProject | null;
};

export type TWorkspaceAskResponse = {
  /** Plain text with `[n]` citations; render it as text. */
  answer: string;
  answered: boolean;
  citations: TWorkspaceAskCitation[];
  sources: TWorkspaceAskCitation[];
  model?: string;
};

export type TWorkspaceSearchStatus = {
  ask_enabled: boolean;
  ask_disabled_reason: string | null;
  mode: TWorkspaceSearchMode;
  types: TWorkspaceSearchType[];
};

export type TWorkspaceSearchErrorCode =
  | "ASK_NOT_CONFIGURED"
  | "ASK_PROVIDER_ERROR"
  | "RATE_LIMITED"
  | "INVALID_REQUEST";
