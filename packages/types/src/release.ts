/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

/** Releases, milestones and initiatives (`plane.nexus` in the API, its "release" feature group). */

import type { TStateGroups } from "./state";

/** Linked work items the user can view: in all, and per state group. */
export type TPlanningProgress = {
  total: number;
  backlog: number;
  unstarted: number;
  started: number;
  completed: number;
  cancelled: number;
};

/** One linked work item, as the release, milestone and initiative lists show it. */
export type TPlanningWorkItem = {
  id: string;
  name: string;
  project_id: string;
  project_identifier: string;
  sequence_id: number;
  state_id: string | null;
  state_name: string | null;
  state_group: TStateGroups | null;
  state_color: string | null;
  priority: string;
};

/** A page of a paginated list. */
export type TPlanningPage<T> = {
  results: T[];
  total_count: number;
  total_pages: number;
  next_page_results: boolean;
  prev_page_results: boolean;
};

/** The refusal codes the release endpoints send. */
export type TPlanningErrorCode = "NO_WORK_ITEMS";

// ---------------------------------------------------------------- releases

export const RELEASE_STATUSES = ["unreleased", "released", "cancelled"] as const;
export type TReleaseStatus = (typeof RELEASE_STATUSES)[number];

export type TRichDescription = {
  description_html: string;
  description_json: Record<string, unknown>;
  description_stripped: string;
};

export type TRelease = {
  id: string;
  workspace: string;
  name: string;
  description: TRichDescription;
  status: TReleaseStatus;
  /** What the UI calls the release date. */
  release_date: string | null;
  /** A second stored date the UI does not show. */
  target_date: string | null;
  lead: string | null;
  /** The release tag (version) id. */
  tag: string | null;
  is_latest: boolean;
  is_prerelease: boolean;
  label_ids: string[];
  progress: TPlanningProgress;
  external_source: string | null;
  external_id: string | null;
  created_at: string;
  updated_at: string;
  created_by: string | null;
  updated_by: string | null;
};

export type TReleasePayload = Partial<
  Pick<TRelease, "name" | "status" | "release_date" | "target_date" | "lead" | "tag" | "is_prerelease">
> & {
  description_html?: string;
  description_json?: Record<string, unknown>;
};

export type TReleaseLabel = {
  id: string;
  workspace: string;
  name: string;
  color: string;
  sort_order: number;
  created_at: string;
  updated_at: string;
};

export type TReleaseLabelPayload = Partial<Pick<TReleaseLabel, "name" | "color" | "sort_order">>;

export type TReleaseTag = {
  id: string;
  workspace: string;
  version: string;
  description: string;
  commit_hash: string;
  git_tag: string;
  created_at: string;
  updated_at: string;
};

export type TReleaseTagPayload = Partial<Pick<TReleaseTag, "version" | "description" | "commit_hash" | "git_tag">>;

export type TReleaseChangelog = {
  id: string;
  release: string;
  changelog: TRichDescription;
  updated_at: string;
};

export type TReleaseChangelogPayload = {
  description_html: string;
  description_json?: Record<string, unknown>;
};

/** A changelog drafted from the release's work items; `saved` when it also replaced the stored one. */
export type TReleaseChangelogDraft = TRichDescription & {
  work_item_count: number;
  saved: boolean;
};

// ---------------------------------------------------------------- milestones

export type TMilestone = {
  id: string;
  workspace: string;
  project: string;
  title: string;
  target_date: string | null;
  progress: TPlanningProgress;
  external_source: string | null;
  external_id: string | null;
  created_at: string;
  updated_at: string;
  created_by: string | null;
  updated_by: string | null;
};

export type TMilestonePayload = Partial<Pick<TMilestone, "title" | "target_date">>;

// ---------------------------------------------------------------- initiatives

export const INITIATIVE_STATES = ["DRAFT", "PLANNED", "ACTIVE", "COMPLETED", "CLOSED"] as const;
export type TInitiativeState = (typeof INITIATIVE_STATES)[number];

export type TInitiative = {
  id: string;
  workspace: string;
  name: string;
  /** The description as plain text. */
  description: string;
  description_html: string;
  description_stripped: string;
  start_date: string | null;
  end_date: string | null;
  logo_props: Record<string, unknown>;
  state: TInitiativeState;
  lead: string | null;
  progress: TPlanningProgress;
  created_at: string;
  updated_at: string;
  created_by: string | null;
  updated_by: string | null;
};

export type TInitiativePayload = Partial<Pick<TInitiative, "name" | "start_date" | "end_date" | "state" | "lead">> & {
  description_html?: string;
};

/** A project linked to an initiative (the fields the screens read). */
export type TInitiativeProject = {
  id: string;
  name: string;
  identifier: string;
  logo_props?: Record<string, unknown>;
};
