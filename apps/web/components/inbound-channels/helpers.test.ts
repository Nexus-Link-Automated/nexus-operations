/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { describe, expect, it } from "vitest";
import { InboundServiceError } from "@plane/services";
import {
  draftFor,
  formFieldRowErrors,
  formUrl,
  inboundErrorMessage,
  inboundFieldErrors,
  newField,
  toInput,
  validateFormFields,
  webhookBasicAuthUrl,
  webhookUrl,
} from "./helpers";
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
    // Recommended: the token as the basic-auth password, out of the logged path. Without an absolute base (no page
    // origin here) it falls back to the path form; the dialog test checks the real basic-auth address.
    const basic = webhookBasicAuthUrl({ id: "c1" }, "inb_x");
    if (/^https?:/.test(webhookUrl({ id: "c1" }))) {
      const url = new URL(basic);
      expect([url.username, url.password, url.pathname]).toEqual(["inbound", "inb_x", "/api/v1/inbound/email/c1/"]);
    } else {
      expect(basic).toBe(webhookUrl({ id: "c1" }, "inb_x"));
    }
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

describe("form builder checks", () => {
  it("passes the default form", () => {
    expect(validateFormFields(draftFor("form").form_fields)).toEqual({ form: undefined, rows: {} });
  });

  it("names each problem on its own row", () => {
    const fields = [
      { ...newField(0), id: "a", label: "Subject", maps_to: "title" },
      { ...newField(1), id: "b", label: " ", maps_to: "title" },
      { ...newField(2, "select"), id: "c", label: "Kind" },
      { ...newField(3, "select"), id: "d", label: "Plan", options: ["Pro", "Pro"] },
      { ...newField(4), id: "e", label: "P1", maps_to: "property:x" },
      { ...newField(5), id: "f", label: "P2", maps_to: "property:x" },
    ];
    expect(validateFormFields(fields)).toEqual({
      form: undefined,
      rows: {
        1: ["label_required", "mapping_taken"],
        2: ["options_required"],
        3: ["options_unique"],
        5: ["mapping_taken"],
      },
    });
  });

  it("needs one to twenty fields", () => {
    expect(validateFormFields([]).form).toBe("no_fields");
    const many = Array.from({ length: 21 }, (_, i) => ({ ...newField(i), label: `F${i}` }));
    expect(validateFormFields(many).form).toBe("too_many_fields");
  });

  it("reads the API's per-field form errors by index", () => {
    const error = new InboundServiceError(400, {
      error: "The form fields are not valid.",
      errors: { "form_fields[2]": { label: "Required.", maps_to: "Only one field can map to title." }, name: ["x"] },
    });
    expect(formFieldRowErrors(error)).toEqual({ 2: "label: Required. maps_to: Only one field can map to title." });
    expect(formFieldRowErrors(new Error("x"))).toEqual({});
  });
});

describe("error message", () => {
  it("never shows the client's stand-in text for a crash or a network error", () => {
    expect(inboundErrorMessage(t, new InboundServiceError(500, "<html>Bad gateway</html>"))).toBe(
      "intake_channels.errors.generic"
    );
    expect(inboundErrorMessage(t, new InboundServiceError(0, undefined))).toBe("intake_channels.errors.generic");
    expect(inboundErrorMessage(t, new InboundServiceError(429, { detail: "Request was throttled." }))).toBe(
      "Request was throttled."
    );
  });
});
