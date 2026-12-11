/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

/** God mode → Search (`/api/instances/search/`). */

export type TInstanceSearchEmbeddings = {
  enabled: boolean;
  base_url: string;
  model: string;
  /** "********" when a key is stored, "" when none; never the key itself. */
  api_key: string;
  dimensions: number | null;
  daily_token_limit: number;
};

export type TInstanceSearchEmbeddingsUpdate = Partial<Omit<TInstanceSearchEmbeddings, "dimensions">> & {
  dimensions?: number;
};

export type TInstanceSearchVectorsReason =
  | ""
  | "disabled"
  | "incomplete_settings"
  | "extension_unavailable"
  | "extension_not_installed"
  | "table_missing"
  | "dimension_mismatch";

export type TInstanceSearchVectors = {
  ready: boolean;
  reason: TInstanceSearchVectorsReason;
  extension: { available: boolean; installed: boolean; version: string | null };
  table_dimensions: number | null;
  documents: number;
  embedded_documents: number;
  tokens_today: number;
  daily_token_limit: number;
  requests_today: number;
  failures_today: number;
  last_error: string;
  last_7_days: { day: string; tokens: number; requests: number }[];
};

export type TInstanceSearchBackfillStatus = "queued" | "running" | "done" | "failed";

export type TInstanceSearchBackfill = {
  id: string;
  status: TInstanceSearchBackfillStatus;
  workspace: string | null;
  rebuild: boolean;
  progress: Record<string, { total: number; done: number }>;
  error: string;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  requested_by: string | null;
};

export type TInstanceSearchSettings = {
  embeddings: TInstanceSearchEmbeddings;
  vectors: TInstanceSearchVectors;
  text_config: string;
  trigrams: boolean;
  ask_enabled: boolean;
  index: Record<"work_item" | "comment" | "page", number>;
  backfill: TInstanceSearchBackfill | null;
};
