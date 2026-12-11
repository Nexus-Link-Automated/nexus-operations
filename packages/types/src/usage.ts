/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

/** Usage of coding jobs and agent turns (`plane.usage`): tokens, model, duration, estimated cost, monthly caps. */

export type TUsageKind = "coding_job" | "agent_turn";
export type TUsageSource = "coding_job" | "agent_channel" | "agent_dm" | "agents_page";
export type TUsageGroupBy = "month" | "member" | "agent" | "project" | "model" | "kind" | "source";

export type TUsageMetrics = {
  runs: number;
  coding_jobs: number;
  agent_turns: number;
  input_tokens: number;
  output_tokens: number;
  cached_read_tokens: number;
  cached_write_tokens: number;
  /** Input plus output. */
  tokens: number;
  /** Estimated, in US dollars; null when nothing in it has a price. */
  cost_usd: number | null;
  duration_ms: number;
  /** Ran, but the agent reported no tokens. */
  untracked_runs: number;
  /** Has tokens, but its model has no price yet. */
  unpriced_runs: number;
};

export type TUsageGroup = TUsageMetrics & {
  key: string | null;
  label: string;
  is_bot?: boolean;
};

export type TUsageSummary = {
  timezone: string;
  /** `YYYY-MM`, inclusive. */
  from: string;
  to: string;
  group_by: TUsageGroupBy | null;
  totals: TUsageMetrics;
  results?: TUsageGroup[];
};

export type TUsageMeasure = "tokens" | "cost_usd" | "coding_jobs";
export type TUsageCapScope = "workspace" | "member";

/** One limit that applies to the caller this month, with what is used. */
export type TUsageCapStatus = {
  scope: TUsageCapScope;
  cap_id: string;
  member: string | null;
  measure: TUsageMeasure;
  limit: number;
  used: number;
  reached: boolean;
  resets_at: string;
  timezone: string;
};

export type TMyUsage = TUsageSummary & { caps: TUsageCapStatus[] };

export type TUsageRecord = {
  id: string;
  kind: TUsageKind;
  source: TUsageSource;
  member: string | null;
  member_name: string;
  member_is_bot: boolean;
  project: string | null;
  agent: string;
  agent_name: string;
  agent_id: string | null;
  model: string;
  coding_job: string | null;
  work_item: string | null;
  tokens_reported: boolean;
  input_tokens: number;
  output_tokens: number;
  cached_read_tokens: number;
  cached_write_tokens: number;
  tokens: number;
  duration_ms: number | null;
  turns: number;
  cost_usd: number | null;
  started_at: string;
  finished_at: string | null;
};

/** A coding job's usage: `tracked` false for a job from before usage tracking. */
export type TCodingJobUsage = { job: string; tracked: false } | ({ job: string; tracked: true } & TUsageRecord);

export type TUsageCap = {
  id: string;
  scope: TUsageCapScope;
  /** With scope `member`: null is the default for every member, an id is that member's own cap. */
  member: string | null;
  member_name: string;
  max_tokens: number | null;
  max_cost_usd: number | null;
  max_coding_jobs: number | null;
  created_at: string;
  updated_at: string;
};

export type TUsageCapInput = {
  scope: TUsageCapScope;
  member?: string | null;
  max_tokens: number | null;
  max_cost_usd: number | null;
  max_coding_jobs: number | null;
};

export type TUsageQuery = {
  group_by?: TUsageGroupBy;
  from?: string;
  to?: string;
  kind?: TUsageKind;
  member?: string;
  project?: string;
  agent?: string;
};

/** God mode's price table: US dollars per million tokens. */
export type TUsagePrice = {
  id: string;
  model: string;
  input_per_million: number | null;
  cached_input_per_million: number | null;
  output_per_million: number | null;
  created_at: string;
  updated_at: string;
};

export type TUsagePriceInput = Pick<
  TUsagePrice,
  "model" | "input_per_million" | "cached_input_per_million" | "output_per_million"
>;

export type TUsageModelSeen = { model: string; records: number; unpriced: number; has_price: boolean };

export type TUsagePriceList = { results: TUsagePrice[]; models_seen: TUsageModelSeen[] };
