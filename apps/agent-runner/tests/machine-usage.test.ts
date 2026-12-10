/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { describe, expect, it } from "vitest";

import { emptyUsage } from "../src/machine/acp-session.ts";
import { usageBody } from "../src/machine/job.ts";
import { addUsage, readTurnUsage } from "../src/machine/usage.ts";

// Prompt responses as the agents send them: the Plane adapters' `_meta`, and Gemini CLI 0.65's draft ACP `usage`.
const RESPONSES: unknown[] = [
  {
    stopReason: "end_turn",
    _meta: { "plane/usage": { model: "gpt-5.2-codex", inputTokens: 120, outputTokens: 20, cachedReadTokens: 100 } },
  },
  {
    stopReason: "end_turn",
    usage: { inputTokens: 1200, outputTokens: 80, cachedReadTokens: 1000, thoughtTokens: 40, totalTokens: 1280 },
    _meta: { quota: { token_count: { input_tokens: 1200, output_tokens: 80 }, model_usage: [] } },
  },
  { stopReason: "end_turn" },
  { stopReason: "cancelled", _meta: { "plane/usage": { inputTokens: -1, cachedWriteTokens: 9 } } },
];

describe("the machine's usage reader", () => {
  it("reads every shape as the adapters' own reader (`readTurnUsage` in @plane/acp-adapters) does", () => {
    expect(RESPONSES.map((response) => readTurnUsage(response))).toEqual([
      { model: "gpt-5.2-codex", inputTokens: 120, outputTokens: 20, cachedReadTokens: 100, cachedWriteTokens: 0 },
      { inputTokens: 1200, outputTokens: 120, cachedReadTokens: 1000, cachedWriteTokens: 0 },
      undefined,
      { inputTokens: 0, outputTokens: 0, cachedReadTokens: 0, cachedWriteTokens: 0 },
    ]);
  });

  it("adds a job's turns, the later model winning", () => {
    const first = readTurnUsage(RESPONSES[0]);
    const second = readTurnUsage(RESPONSES[1]);
    expect(addUsage(first, second)).toEqual({
      model: "gpt-5.2-codex",
      inputTokens: 1320,
      outputTokens: 140,
      cachedReadTokens: 1100,
      cachedWriteTokens: 0,
    });
    expect(addUsage(undefined, undefined)).toBeUndefined();
  });

  it("sends tokens only when the agent reported some", () => {
    const usage = emptyUsage();
    expect(usageBody(usage, 1500.6)).toEqual({ duration_ms: 1501, turns: 0 });
    usage.model = "claude-opus-5-5";
    usage.turns = 2;
    expect(usageBody(usage, 10)).toEqual({ model: "claude-opus-5-5", duration_ms: 10, turns: 2 });
    usage.tokens = { inputTokens: 5, outputTokens: 1, cachedReadTokens: 0, cachedWriteTokens: 0 };
    expect(usageBody(usage, 10)).toEqual({
      model: "claude-opus-5-5",
      input_tokens: 5,
      output_tokens: 1,
      cached_read_tokens: 0,
      cached_write_tokens: 0,
      duration_ms: 10,
      turns: 2,
    });
  });
});
