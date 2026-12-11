/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { numberValue, objectValue } from "../core/json.ts";

/** A turn's token counts; input includes cache reads and writes. */
export interface ClaudeTurnCounts {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedReadTokens: number;
  readonly cachedWriteTokens: number;
}

const KEYS = ["inputTokens", "outputTokens", "cachedReadTokens", "cachedWriteTokens"] as const;
const ZERO: ClaudeTurnCounts = { inputTokens: 0, outputTokens: 0, cachedReadTokens: 0, cachedWriteTokens: 0 };

function counts(input: unknown, output: unknown, cacheRead: unknown, cacheWrite: unknown): ClaudeTurnCounts {
  const read = numberValue(cacheRead) ?? 0;
  const write = numberValue(cacheWrite) ?? 0;
  return {
    inputTokens: (numberValue(input) ?? 0) + read + write,
    outputTokens: numberValue(output) ?? 0,
    cachedReadTokens: read,
    cachedWriteTokens: write,
  };
}

/** The `result`'s `usage`: this query's main agent loop only (no Task subagents, no compaction). */
export function mainLoopCounts(usage: unknown): ClaudeTurnCounts {
  const value = objectValue(usage);
  return counts(
    value.input_tokens,
    value.output_tokens,
    value.cache_read_input_tokens,
    value.cache_creation_input_tokens
  );
}

/**
 * The `result`'s `modelUsage` added up over its models: every model call of the session so far, subagents and
 * compaction included. Undefined when it carries no token counts.
 */
export function modelUsageTotals(modelUsage: unknown): ClaudeTurnCounts | undefined {
  let total: ClaudeTurnCounts | undefined;
  for (const entry of Object.values(objectValue(modelUsage))) {
    const value = objectValue(entry);
    if (numberValue(value.inputTokens) === undefined && numberValue(value.outputTokens) === undefined) continue;
    const row = counts(
      value.inputTokens,
      value.outputTokens,
      value.cacheReadInputTokens,
      value.cacheCreationInputTokens
    );
    total = total ? add(total, row) : row;
  }
  return total;
}

function add(left: ClaudeTurnCounts, right: ClaudeTurnCounts): ClaudeTurnCounts {
  return {
    inputTokens: left.inputTokens + right.inputTokens,
    outputTokens: left.outputTokens + right.outputTokens,
    cachedReadTokens: left.cachedReadTokens + right.cachedReadTokens,
    cachedWriteTokens: left.cachedWriteTokens + right.cachedWriteTokens,
  };
}

function atLeast(value: ClaudeTurnCounts, floor: ClaudeTurnCounts): boolean {
  return KEYS.every((key) => value[key] >= floor[key]);
}

/**
 * What each turn of one Claude session used. The adapter runs each turn as its own `query()` (resuming the
 * session after the first), and the two counts a `result` carries both fall short:
 * - `usage` is per query but covers only the main agent loop: Task subagents and compaction are left out.
 * - `modelUsage` covers every call, but a resumed session starts from the totals its transcript saved, so
 *   each result carries the earlier turns too.
 *
 * So a turn is the growth of `modelUsage` since the last turn this process saw (or all of it, for the
 * session's first query), when that is at least the main loop's `usage`; otherwise (no earlier total, as
 * right after a restart, or totals that went back) it is `usage`. This never counts a turn twice: at worst
 * it counts only the main loop, as `usage` alone would.
 */
export class ClaudeUsageMeter {
  #seen: ClaudeTurnCounts | undefined;

  /** `fresh`: this query started the session (no resume), so its `modelUsage` is this turn alone. */
  turn(result: { readonly usage?: unknown; readonly modelUsage?: unknown }, fresh: boolean): ClaudeTurnCounts {
    const main = mainLoopCounts(result.usage);
    const totals = modelUsageTotals(result.modelUsage);
    if (!totals) return main;
    const base = fresh ? ZERO : this.#seen;
    let turn = main;
    if (base && atLeast(totals, base)) {
      const growth = Object.fromEntries(
        KEYS.map((key) => [key, totals[key] - base[key]])
      ) as unknown as ClaudeTurnCounts;
      if (atLeast(growth, main)) turn = growth;
    }
    // Totals only grow; a smaller one (a crashed query's zeroes) must not become the base of the next turn.
    if (fresh || !this.#seen || atLeast(totals, this.#seen)) this.#seen = totals;
    return turn;
  }
}
