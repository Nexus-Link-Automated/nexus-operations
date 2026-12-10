/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { describe, expect, it } from "vitest";

import { TurnUsage, addUsage, readTurnUsage } from "../src/core/usage.ts";

describe("turn usage", () => {
  it("sums reports, ignores junk counts and falls back to the session's model", () => {
    const usage = new TurnUsage();
    expect(usage.report("m")).toBeUndefined();
    usage.add({ inputTokens: 10, outputTokens: 2 });
    usage.add({ inputTokens: 5.7, outputTokens: -3, cachedReadTokens: Number.NaN, cachedWriteTokens: 1 });
    expect(usage.report("fallback")).toEqual({
      model: "fallback",
      inputTokens: 15,
      outputTokens: 2,
      cachedReadTokens: 0,
      cachedWriteTokens: 1,
    });
    usage.add({}, "provider-model");
    expect(usage.report("fallback")?.model).toBe("provider-model");
  });

  it("reads the adapters' _meta report", () => {
    expect(
      readTurnUsage({
        stopReason: "end_turn",
        _meta: {
          "plane/usage": { model: "gpt-test", inputTokens: 100, outputTokens: 20, cachedReadTokens: 30 },
        },
      })
    ).toEqual({ model: "gpt-test", inputTokens: 100, outputTokens: 20, cachedReadTokens: 30, cachedWriteTokens: 0 });
  });

  it("reads Gemini CLI 0.65's draft ACP usage, counting thoughts as output", () => {
    // Recorded from Gemini CLI 0.65.0's `buildPromptResponse`.
    const response = {
      stopReason: "end_turn",
      usage: { inputTokens: 1200, outputTokens: 80, cachedReadTokens: 1000, thoughtTokens: 40, totalTokens: 1280 },
      _meta: {
        quota: {
          token_count: { input_tokens: 1200, output_tokens: 80 },
          model_usage: [{ model: "gemini-2.5-pro", token_count: { input_tokens: 1200, output_tokens: 80 } }],
        },
      },
    };
    expect(readTurnUsage(response)).toEqual({
      inputTokens: 1200,
      outputTokens: 120,
      cachedReadTokens: 1000,
      cachedWriteTokens: 0,
    });
  });

  it("has nothing for a response without usage, and never more cached than input", () => {
    expect(readTurnUsage({ stopReason: "end_turn" })).toBeUndefined();
    expect(readTurnUsage(undefined)).toBeUndefined();
    expect(readTurnUsage({ _meta: { "plane/usage": "nope" } })).toBeUndefined();
    expect(
      readTurnUsage({ _meta: { "plane/usage": { inputTokens: 5, cachedReadTokens: 9, cachedWriteTokens: 7 } } })
    ).toMatchObject({ inputTokens: 5, cachedReadTokens: 5, cachedWriteTokens: 5 });
  });

  it("adds the turns of a job", () => {
    const one = { model: "a", inputTokens: 1, outputTokens: 2, cachedReadTokens: 3, cachedWriteTokens: 4 };
    const two = { inputTokens: 10, outputTokens: 20, cachedReadTokens: 30, cachedWriteTokens: 40 };
    expect(addUsage(undefined, one)).toBe(one);
    expect(addUsage(one, undefined)).toBe(one);
    expect(addUsage(one, two)).toEqual({
      model: "a",
      inputTokens: 11,
      outputTokens: 22,
      cachedReadTokens: 33,
      cachedWriteTokens: 44,
    });
  });
});
