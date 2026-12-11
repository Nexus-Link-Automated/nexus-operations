/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { describe, expect, it, vi } from "vitest";
import { makeChannel, fakeInboundService, makeSuggestion } from "@/components/inbound-channels/test-utils";
import { InboundChannelStore } from "./inbound-channel.store";

describe("InboundChannelStore", () => {
  it("loads a project's channels and keeps them per project", async () => {
    const service = fakeInboundService({ list: vi.fn().mockResolvedValue([makeChannel("c1")]) });
    const store = new InboundChannelStore({ service });
    expect(store.getChannels("p1")).toBeUndefined();
    await store.fetchChannels("acme", "p1");
    expect(store.getChannels("p1")?.map((c) => c.id)).toEqual(["c1"]);
    expect(store.getChannels("p2")).toBeUndefined();
    expect(service.list).toHaveBeenCalledWith("acme", "p1");
  });

  it("never keeps a webhook token, but hands it to the caller once", async () => {
    const service = fakeInboundService({
      create: vi.fn().mockResolvedValue({ ...makeChannel("c2", { kind: "webhook" }), token: "inb_secret" }),
      rotate: vi.fn().mockResolvedValue({ ...makeChannel("c2", { kind: "webhook" }), token: "inb_new" }),
    });
    const store = new InboundChannelStore({ service });
    await store.fetchChannels("acme", "p1");
    const created = await store.createChannel("acme", "p1", { kind: "webhook", name: "Hook" });
    expect(created.token).toBe("inb_secret");
    expect(JSON.stringify(store.channelsMap)).not.toContain("inb_secret");
    const rotated = await store.rotateChannel("acme", "p1", "c2");
    expect(rotated.token).toBe("inb_new");
    expect(JSON.stringify(store.channelsMap)).not.toContain("inb_new");
  });

  it("updates and removes in place", async () => {
    const service = fakeInboundService({
      list: vi.fn().mockResolvedValue([makeChannel("c1"), makeChannel("c2")]),
      update: vi.fn().mockResolvedValue(makeChannel("c1", { name: "Renamed" })),
    });
    const store = new InboundChannelStore({ service });
    await store.fetchChannels("acme", "p1");
    await store.updateChannel("acme", "p1", "c1", { name: "Renamed" });
    expect(store.getChannels("p1")?.map((c) => c.name)).toEqual(["Renamed", "Channel c2"]);
    await store.removeChannel("acme", "p1", "c2");
    expect(store.getChannels("p1")?.map((c) => c.id)).toEqual(["c1"]);
  });

  it("drops a list answer that an older request brings back late", async () => {
    const first: { resolve?: (value: ReturnType<typeof makeChannel>[]) => void } = {};
    const service = fakeInboundService({
      list: vi
        .fn()
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              first.resolve = resolve;
            })
        )
        .mockResolvedValueOnce([makeChannel("new")]),
    });
    const store = new InboundChannelStore({ service });
    const older = store.fetchChannels("acme", "p1");
    await store.fetchChannels("acme", "p1");
    first.resolve?.([makeChannel("old")]);
    await older;
    expect(store.getChannels("p1")?.map((c) => c.id)).toEqual(["new"]);
  });

  it("keeps suggestions per work item and updates a decided one", async () => {
    const service = fakeInboundService({
      suggestions: vi.fn().mockResolvedValue({ ai_available: true, results: [makeSuggestion("s1")] }),
      decide: vi.fn().mockResolvedValue(makeSuggestion("s1", { status: "applied" })),
    });
    const store = new InboundChannelStore({ service });
    await store.fetchSuggestions("acme", "p1", "w1");
    expect(store.getSuggestions("w1")?.results[0].status).toBe("open");
    await store.decideSuggestion("acme", "p1", "w1", "s1", "apply");
    expect(service.decide).toHaveBeenCalledWith("acme", "p1", "w1", "s1", "apply");
    expect(store.getSuggestions("w1")?.results[0].status).toBe("applied");
  });

  it("passes refusals through", async () => {
    const service = fakeInboundService({ list: vi.fn().mockRejectedValue(new Error("403")) });
    const store = new InboundChannelStore({ service });
    await expect(store.fetchChannels("acme", "p1")).rejects.toThrow("403");
    expect(store.getChannels("p1")).toBeUndefined();
  });
});
