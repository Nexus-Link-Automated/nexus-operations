/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { afterEach, describe, expect, it } from "vitest";

import { CloseCode } from "../src/proxy.ts";
import { turnUsage } from "../src/usage.ts";
import { initialize, startHarness, type Harness } from "./helpers/harness.ts";
import { AGENT_ID, BRIDGE_SECRET, USER_ID, WORKSPACE_SLUG } from "./helpers/stub-api.ts";
import { waitUntil } from "./helpers/ws-client.ts";

/** What the Plane adapters answer `session/prompt` with (`@plane/acp-adapters`, `_meta["plane/usage"]`). */
const REPORTED = {
  stopReason: "end_turn",
  _meta: {
    "plane/usage": {
      model: "claude-opus-5-5",
      inputTokens: 1200,
      outputTokens: 300,
      cachedReadTokens: 1000,
      cachedWriteTokens: 0,
    },
  },
};
const TOKENS = {
  model: "claude-opus-5-5",
  input_tokens: 1200,
  output_tokens: 300,
  cached_read_tokens: 1000,
  cached_write_tokens: 0,
};
const SECRET = { "X-Agent-Bridge-Secret": BRIDGE_SECRET };

let harness: Harness | undefined;
afterEach(async () => {
  await harness?.stop();
  harness = undefined;
});

describe("turnUsage", () => {
  it("reads the adapters' report and counts the turn", () => {
    expect(turnUsage(REPORTED, 1234.4)).toEqual({ ...TOKENS, duration_ms: 1234, turns: 1 });
  });

  it("reads the draft ACP usage Gemini CLI sends, thoughts as output", () => {
    const gemini = {
      stopReason: "end_turn",
      usage: { inputTokens: 10, outputTokens: 5, thoughtTokens: 2, cachedReadTokens: 4 },
    };
    expect(turnUsage(gemini, 50)).toEqual({
      input_tokens: 10,
      output_tokens: 7,
      cached_read_tokens: 4,
      cached_write_tokens: 0,
      duration_ms: 50,
      turns: 1,
    });
  });

  it("has only the time when the agent reports nothing, and drops junk", () => {
    expect(turnUsage({ stopReason: "end_turn" }, -5)).toEqual({ duration_ms: 0, turns: 1 });
    expect(turnUsage(null, 10)).toEqual({ duration_ms: 10, turns: 1 });
    expect(
      turnUsage({ _meta: { "plane/usage": { inputTokens: -3, outputTokens: "9", cachedReadTokens: 50 } } }, 1)
    ).toEqual({
      input_tokens: 0,
      output_tokens: 0,
      cached_read_tokens: 0,
      cached_write_tokens: 0,
      duration_ms: 1,
      turns: 1,
    });
  });
});

describe("usage reaches the API", () => {
  it("with a channel mention's reply", async () => {
    harness = await startHarness();
    harness.transport.script = async () => REPORTED;
    const body = {
      run_id: "0123456789abcdef0123456789abcdef",
      user_id: USER_ID,
      workspace_slug: WORKSPACE_SLUG,
      agent_id: AGENT_ID,
      permission_level: "ask_writes",
      prompt: "hi",
      timeout_ms: 5_000,
    };
    const h = harness;
    expect(
      (
        await h.http("/internal/channel-sessions", {
          method: "POST",
          body,
          cookie: null,
          origin: null,
          headers: SECRET,
        })
      ).status
    ).toBe(202);
    const reply = await waitUntil(() => h.api.replies[0]);
    expect(reply.usage).toEqual({ ...TOKENS, duration_ms: expect.any(Number), turns: 1 });
    expect(h.api.usageReports).toEqual([]);
  });

  it("with an agent DM turn's reply", async () => {
    harness = await startHarness();
    harness.transport.script = async () => REPORTED;
    const body = {
      run_id: "a".repeat(32),
      channel_id: "77777777-7777-4777-8777-777777777777",
      user_id: USER_ID,
      workspace_slug: WORKSPACE_SLUG,
      agent_id: AGENT_ID,
      permission_level: "ask_writes",
      prompt: "And WEB-3?",
      primer: "And WEB-3?",
      session_ref: null,
      timeout_ms: 5_000,
    };
    const h = harness;
    expect(
      (await h.http("/internal/dm-turns", { method: "POST", body, cookie: null, origin: null, headers: SECRET })).status
    ).toBe(202);
    const reply = await waitUntil(() => h.api.replies[0]);
    expect(reply).toMatchObject({ status: "ok", usage: { ...TOKENS, turns: 1 } });
  });

  it("from each turn of an agents-page chat, as its own report", async () => {
    harness = await startHarness();
    harness.transport.script = async () => REPORTED;
    const h = harness;
    const client = h.connect();
    await client.opened;
    await initialize(client);
    await client.request("session/new", { cwd: "/", mcpServers: [] });
    const answer = await client.request("session/prompt", { sessionId: "fake-session-1", prompt: [] });
    // The browser still gets the agent's answer as it was.
    expect(answer.result).toMatchObject({ stopReason: "end_turn", _meta: REPORTED._meta });
    const report = await waitUntil(() => h.api.usageReports[0]);
    expect(report).toEqual({
      user_id: USER_ID,
      workspace_slug: WORKSPACE_SLUG,
      agent_id: AGENT_ID,
      usage: { ...TOKENS, duration_ms: expect.any(Number), turns: 1 },
    });
    await client.request("session/prompt", { sessionId: "fake-session-1", prompt: [] });
    await waitUntil(() => h.api.usageReports.length === 2);
  });
});

describe("a monthly usage cap", () => {
  it("closes an agents-page chat with its own code", async () => {
    harness = await startHarness();
    harness.api.usageCapped.add(USER_ID);
    const client = harness.connect();
    expect(await client.closed()).toBe(CloseCode.usageCapReached);
    expect(harness.transport.agents).toHaveLength(0);
  });

  it("is reported for a channel mention as usage_cap, for the API's note", async () => {
    harness = await startHarness();
    harness.api.usageCapped.add(USER_ID);
    const body = {
      run_id: "0123456789abcdef0123456789abcdef",
      user_id: USER_ID,
      workspace_slug: WORKSPACE_SLUG,
      agent_id: AGENT_ID,
      permission_level: "ask_writes",
      prompt: "hi",
      timeout_ms: 5_000,
    };
    const h = harness;
    await h.http("/internal/channel-sessions", { method: "POST", body, cookie: null, origin: null, headers: SECRET });
    expect(await waitUntil(() => h.api.replies[0])).toEqual({
      run_id: body.run_id,
      status: "failed",
      error: "usage_cap",
    });
  });
});
