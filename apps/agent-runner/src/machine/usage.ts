/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

/**
 * A prompt turn's usage, read from the agent's `session/prompt` response: the Plane adapters'
 * `_meta["plane/usage"]`, else the draft ACP `usage` some agents send. Kept in step with
 * `readTurnUsage` in `@plane/acp-adapters`; not imported from there, which would bundle every
 * adapter into the machine service.
 */
export interface TurnTokens {
  readonly model?: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedReadTokens: number;
  readonly cachedWriteTokens: number;
}

export const USAGE_META_KEY = "plane/usage";

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

export function readTurnUsage(response: unknown): TurnTokens | undefined {
  const body = record(response);
  const ours = record(record(body._meta)[USAGE_META_KEY]);
  const draft = record(body.usage);
  let source: Record<string, unknown>;
  let model = "";
  if (Object.keys(ours).length) {
    source = ours;
    model = typeof ours.model === "string" ? ours.model.slice(0, 120) : "";
  } else if (Object.keys(draft).length) {
    // Draft ACP leaves thought tokens out of `outputTokens`; they are billed as output.
    source = { ...draft, outputTokens: count(draft.outputTokens) + count(draft.thoughtTokens) };
  } else {
    return undefined;
  }
  const inputTokens = count(source.inputTokens);
  return {
    ...(model ? { model } : {}),
    inputTokens,
    outputTokens: count(source.outputTokens),
    cachedReadTokens: Math.min(count(source.cachedReadTokens), inputTokens),
    cachedWriteTokens: Math.min(count(source.cachedWriteTokens), inputTokens),
  };
}

/** The turns of one job added up. The later model wins. */
export function addUsage(left: TurnTokens | undefined, right: TurnTokens | undefined): TurnTokens | undefined {
  if (!left) return right;
  if (!right) return left;
  const model = right.model || left.model;
  return {
    ...(model ? { model } : {}),
    inputTokens: left.inputTokens + right.inputTokens,
    outputTokens: left.outputTokens + right.outputTokens,
    cachedReadTokens: left.cachedReadTokens + right.cachedReadTokens,
    cachedWriteTokens: left.cachedWriteTokens + right.cachedWriteTokens,
  };
}
