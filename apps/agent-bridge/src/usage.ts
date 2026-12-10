/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

/**
 * What one agent turn used, as the API's usage records take it (`plane.usage`). Read from the
 * `session/prompt` response: the Plane adapters' `_meta["plane/usage"]` (`@plane/acp-adapters`
 * `readTurnUsage`, kept in step here), else the draft ACP `usage` some agents send. Token counts
 * are there only when the agent reported them; the duration always is.
 */
export interface TurnUsage {
  readonly model?: string;
  readonly input_tokens?: number;
  readonly output_tokens?: number;
  readonly cached_read_tokens?: number;
  readonly cached_write_tokens?: number;
  readonly duration_ms: number;
  readonly turns: number;
}

export const USAGE_META_KEY = "plane/usage";

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

export function turnUsage(response: unknown, durationMs: number): TurnUsage {
  const body = record(response);
  const ours = record(record(body._meta)[USAGE_META_KEY]);
  const draft = record(body.usage);
  const base = { duration_ms: Math.max(0, Math.round(durationMs)), turns: 1 };
  let source: Record<string, unknown>;
  let model = "";
  if (Object.keys(ours).length) {
    source = ours;
    model = typeof ours.model === "string" ? ours.model.slice(0, 120) : "";
  } else if (Object.keys(draft).length) {
    // Draft ACP leaves thought tokens out of `outputTokens`; they are billed as output.
    source = { ...draft, outputTokens: count(draft.outputTokens) + count(draft.thoughtTokens) };
  } else {
    return base;
  }
  const input = count(source.inputTokens);
  return {
    ...(model ? { model } : {}),
    input_tokens: input,
    output_tokens: count(source.outputTokens),
    cached_read_tokens: Math.min(count(source.cachedReadTokens), input),
    cached_write_tokens: Math.min(count(source.cachedWriteTokens), input),
    ...base,
  };
}
