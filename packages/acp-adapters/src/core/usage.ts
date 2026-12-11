/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { numberValue, objectValue, stringValue } from "./json.ts";

/**
 * What one prompt turn used, as the adapters report it in the `session/prompt` response's
 * `_meta["plane/usage"]` (ACP v1 has no per-turn usage of its own; its `usage_update` is the
 * context window). The machine service and the agent bridge read it and send it to the CRM, which
 * prices it.
 *
 * `inputTokens` counts every input token, cached ones included; `cachedReadTokens` and
 * `cachedWriteTokens` say how many of them were cache reads and cache writes. `outputTokens`
 * includes reasoning. A provider that reports nothing leaves the turn without this key, and the CRM
 * records only the duration.
 */
export const USAGE_META_KEY = "plane/usage";

export interface TurnUsageReport {
  readonly model?: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedReadTokens: number;
  readonly cachedWriteTokens: number;
}

/** Counts as a provider reports them: any may be missing. */
export type UsageCounts = { [K in Exclude<keyof TurnUsageReport, "model">]?: number | undefined };

const COUNTS = ["inputTokens", "outputTokens", "cachedReadTokens", "cachedWriteTokens"] as const;

function count(value: unknown): number {
  const number = numberValue(value);
  return number !== undefined && number > 0 ? Math.floor(number) : 0;
}

/** Sums what a provider reports during one turn (one model call or several). */
export class TurnUsage {
  #reported = false;
  #model: string | undefined;
  readonly #counts = { inputTokens: 0, outputTokens: 0, cachedReadTokens: 0, cachedWriteTokens: 0 };

  /** Adds one report. Missing, negative or non-numeric counts add nothing. */
  add(counts: UsageCounts, model?: string): void {
    this.#reported = true;
    for (const key of COUNTS) this.#counts[key] += count(counts[key]);
    if (model) this.#model = model;
  }

  get reported(): boolean {
    return this.#reported;
  }

  /** The report for the prompt response, or undefined when the provider said nothing. */
  report(fallbackModel?: string): TurnUsageReport | undefined {
    if (!this.#reported) return undefined;
    const model = this.#model || fallbackModel;
    return { ...(model ? { model } : {}), ...this.#counts };
  }
}

/**
 * Reads a turn's usage from a `session/prompt` response: our adapters' `_meta["plane/usage"]`,
 * else the draft ACP `usage` field some agents already send (Gemini CLI). Undefined when neither
 * is there. A cached count larger than the input is cut to it.
 */
export function readTurnUsage(response: unknown): TurnUsageReport | undefined {
  const body = objectValue(response);
  const ours = objectValue(objectValue(body._meta)[USAGE_META_KEY]);
  const draft = objectValue(body.usage);
  let source: Record<string, unknown>;
  let model: string;
  if (Object.keys(ours).length) {
    source = ours;
    model = stringValue(ours.model);
  } else if (Object.keys(draft).length) {
    // Draft ACP: `outputTokens` leaves out `thoughtTokens`, which are billed as output.
    source = { ...draft, outputTokens: count(draft.outputTokens) + count(draft.thoughtTokens) };
    model = "";
  } else {
    return undefined;
  }
  const inputTokens = count(source.inputTokens);
  return {
    ...(model ? { model: model.slice(0, 120) } : {}),
    inputTokens,
    outputTokens: count(source.outputTokens),
    cachedReadTokens: Math.min(count(source.cachedReadTokens), inputTokens),
    cachedWriteTokens: Math.min(count(source.cachedWriteTokens), inputTokens),
  };
}

/** Adds two reports, e.g. the turns of one coding job. The later model wins. */
export function addUsage(left: TurnUsageReport | undefined, right: TurnUsageReport | undefined) {
  if (!left) return right;
  if (!right) return left;
  const model = right.model || left.model;
  return {
    ...(model ? { model } : {}),
    inputTokens: left.inputTokens + right.inputTokens,
    outputTokens: left.outputTokens + right.outputTokens,
    cachedReadTokens: left.cachedReadTokens + right.cachedReadTokens,
    cachedWriteTokens: left.cachedWriteTokens + right.cachedWriteTokens,
  } satisfies TurnUsageReport;
}
