/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { describe, expect, it, vi } from "vitest";
import { InboundChannelService, InboundServiceError } from "./inbound-channel.service";
import { PublicFormService } from "./public-form.service";

type TSpied = {
  get: () => Promise<unknown>;
  post: () => Promise<unknown>;
  patch: () => Promise<unknown>;
  delete: () => Promise<unknown>;
};

function spied<T extends object>(service: T) {
  const target = service as unknown as TSpied;
  return {
    get: vi.spyOn(target, "get"),
    post: vi.spyOn(target, "post"),
    patch: vi.spyOn(target, "patch"),
    remove: vi.spyOn(target, "delete"),
  };
}

const BASE = "/api/workspaces/acme/projects/p1";

describe("InboundChannelService", () => {
  it("uses the project's session routes for channels", async () => {
    const channels = new InboundChannelService("http://api");
    const { get, post, patch, remove } = spied(channels);
    get.mockResolvedValue({ data: [{ id: "c1" }] });
    post.mockResolvedValue({ data: { id: "c1", token: "inb_x" } });
    patch.mockResolvedValue({ data: { id: "c1", name: "Renamed" } });
    remove.mockResolvedValue({ status: 204 });

    expect(await channels.list("acme", "p1")).toEqual([{ id: "c1" }]);
    expect(get).toHaveBeenLastCalledWith(`${BASE}/inbound-channels/`);
    expect((await channels.create("acme", "p1", { kind: "webhook", name: "Hook" })).token).toBe("inb_x");
    expect(post).toHaveBeenLastCalledWith(`${BASE}/inbound-channels/`, { kind: "webhook", name: "Hook" });
    await channels.update("acme", "p1", "c1", { name: "Renamed" });
    expect(patch).toHaveBeenLastCalledWith(`${BASE}/inbound-channels/c1/`, { name: "Renamed" });
    expect(await channels.remove("acme", "p1", "c1")).toBeUndefined();
    expect(remove).toHaveBeenLastCalledWith(`${BASE}/inbound-channels/c1/`);
    await channels.rotate("acme", "p1", "c1");
    expect(post).toHaveBeenLastCalledWith(`${BASE}/inbound-channels/c1/rotate/`, {});
    await channels.testConnection("acme", "p1", "c1");
    expect(post).toHaveBeenLastCalledWith(`${BASE}/inbound-channels/c1/test/`, {});
    await channels.pollNow("acme", "p1", "c1");
    expect(post).toHaveBeenLastCalledWith(`${BASE}/inbound-channels/c1/poll/`, {});
    await channels.messages("acme", "p1", "c1");
    expect(get).toHaveBeenLastCalledWith(`${BASE}/inbound-channels/c1/messages/`, {});
    await channels.messages("acme", "p1", "c1", "2026-12-01T00:00:00Z");
    expect(get).toHaveBeenLastCalledWith(`${BASE}/inbound-channels/c1/messages/`, {
      params: { before: "2026-12-01T00:00:00Z" },
    });
  });

  it("reads and decides suggestions on an intake item", async () => {
    const channels = new InboundChannelService("http://api");
    const { get, post } = spied(channels);
    get.mockResolvedValue({ data: { ai_available: true, results: [] } });
    post.mockResolvedValue({ data: { id: "s1", status: "applied" } });
    expect(await channels.suggestions("acme", "p1", "w1")).toEqual({ ai_available: true, results: [] });
    expect(get).toHaveBeenLastCalledWith(`${BASE}/intake-issues/w1/suggestions/`);
    await channels.refreshSuggestions("acme", "p1", "w1");
    expect(post).toHaveBeenLastCalledWith(`${BASE}/intake-issues/w1/suggestions/`, {});
    expect((await channels.decide("acme", "p1", "w1", "s1", "apply")).status).toBe("applied");
    expect(post).toHaveBeenLastCalledWith(`${BASE}/intake-issues/w1/suggestions/s1/apply/`, {});
    await channels.decide("acme", "p1", "w1", "s1", "dismiss");
    expect(post).toHaveBeenLastCalledWith(`${BASE}/intake-issues/w1/suggestions/s1/dismiss/`, {});
  });

  it("throws the API's refusal with its status, code and field errors", async () => {
    const channels = new InboundChannelService("http://api");
    const { post } = spied(channels);
    post.mockRejectedValue({
      response: { status: 400, data: { error: "Not valid.", code: "FIELD_NOT_FOR_KIND", errors: { imap_host: "x" } } },
    });
    const error = await channels.create("acme", "p1", { kind: "imap", name: "x" }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(InboundServiceError);
    const refusal = error as InboundServiceError;
    expect([refusal.status, refusal.code, refusal.message]).toEqual([400, "FIELD_NOT_FOR_KIND", "Not valid."]);
    expect(refusal.fieldErrors).toEqual({ imap_host: "x" });
    post.mockRejectedValue(new Error("offline"));
    const offline = (await channels.pollNow("acme", "p1", "c1").catch((e: unknown) => e)) as InboundServiceError;
    expect(offline.status).toBe(0);
  });
});

describe("PublicFormService", () => {
  it("reads and submits a public form by its address", async () => {
    const forms = new PublicFormService("http://api");
    const { get, post } = spied(forms);
    get.mockResolvedValue({ data: { title: "Report a bug", fields: [] } });
    post.mockResolvedValue({ data: { message: "Thanks" } });
    expect((await forms.retrieve("abc/def")).title).toBe("Report a bug");
    expect(get).toHaveBeenLastCalledWith("/api/public/inbound-forms/abc%2Fdef/");
    expect(await forms.submit("abc", { token: "t", values: { subject: "x" } })).toEqual({ message: "Thanks" });
    expect(post).toHaveBeenLastCalledWith("/api/public/inbound-forms/abc/submit/", {
      token: "t",
      values: { subject: "x" },
    });
  });

  it("throws a refusal as an InboundServiceError", async () => {
    const forms = new PublicFormService("http://api");
    const { post } = spied(forms);
    post.mockRejectedValue({ response: { status: 429, data: { error: "Too many.", code: "RATE_LIMITED" } } });
    const error = (await forms
      .submit("abc", { token: "t", values: {} })
      .catch((e: unknown) => e)) as InboundServiceError;
    expect([error.status, error.code]).toEqual([429, "RATE_LIMITED"]);
  });
});
