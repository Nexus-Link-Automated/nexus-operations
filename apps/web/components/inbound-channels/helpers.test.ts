/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { describe, expect, it } from "vitest";
import { InboundServiceError } from "@plane/services";
import { draftFor, inboundErrorMessage, inboundFieldErrors, toInput, webhookUrl, formUrl } from "./helpers";
import { makeChannel } from "./test-utils";

const t = (key: string) => key;

describe("toInput", () => {
  it("sends everything for the kind on create, with numbers as numbers", () => {
    const draft = {
      ...draftFor("imap"),
      name: " Support ",
      imap_host: "imap.x.com",
      imap_username: "u",
      imap_password: "pw",
    };
    const input = toInput(draft);
    expect(input).toMatchObject({
      kind: "imap",
      name: "Support",
      imap_host: "imap.x.com",
      imap_port: 993,
      imap_password: "pw",
    });
    expect(input).not.toHaveProperty("webhook_format");
    expect(input).not.toHaveProperty("form_fields");
  });

  it("sends only what changed on edit, and never an empty secret", () => {
    const channel = makeChannel("c1");
    const draft = { ...draftFor("imap", channel), imap_folder: "Support" };
    expect(toInput(draft, channel)).toEqual({ imap_folder: "Support" });
    expect(toInput({ ...draftFor("imap", channel), imap_password: "new" }, channel)).toEqual({ imap_password: "new" });
    expect(toInput(draftFor("imap", channel), channel)).toEqual({});
  });

  it("starts a form with a title, an email and a details field", () => {
    const draft = draftFor("form");
    expect(draft.form_fields.map((field) => field.maps_to)).toEqual(["title", "email", "description"]);
    const input = toInput({ ...draft, name: "Bugs" });
    expect(input.form_fields).toHaveLength(3);
    expect(input).not.toHaveProperty("imap_host");
  });

  it("does not send a blank Mailgun key", () => {
    const channel = makeChannel("c1", { kind: "webhook", webhook_format: "mailgun", has_signing_key: true });
    expect(toInput(draftFor("webhook", channel), channel)).toEqual({});
  });
});

describe("addresses", () => {
  it("builds the webhook and form addresses", () => {
    expect(webhookUrl({ id: "c1" })).toMatch(/\/api\/v1\/inbound\/email\/c1\/$/);
    expect(webhookUrl({ id: "c1" }, "inb_x")).toMatch(/\/api\/v1\/inbound\/email\/c1\/inb_x\/$/);
    expect(formUrl("abc")).toMatch(/\/forms\/abc$/);
    expect(formUrl(null)).toBe("");
  });
});

describe("errors", () => {
  it("shows the API's message and flattens field errors", () => {
    const error = new InboundServiceError(400, {
      error: "Not valid.",
      errors: { imap_host: ["A host name."], "form_fields[0]": { label: "Required." } },
    });
    expect(inboundErrorMessage(t, error)).toBe("Not valid.");
    expect(inboundFieldErrors(error)).toEqual({
      imap_host: "A host name.",
      "form_fields[0]": '{"label":"Required."}',
    });
    expect(inboundErrorMessage(t, new Error("x"))).toBe("intake_channels.errors.generic");
    expect(inboundFieldErrors(new Error("x"))).toEqual({});
  });
});
