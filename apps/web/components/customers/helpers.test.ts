/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { describe, expect, it, vi } from "vitest";
import { WORKSPACE_SETTINGS, WORKSPACE_SIDEBAR_STATIC_NAVIGATION_ITEMS } from "@plane/constants";
import { CustomerServiceError } from "@plane/services";
import { EUserWorkspaceRoles } from "@plane/types";
import { makeOption, makeProperty } from "./test-utils";

vi.mock("@/hooks/store/user", () => ({ useUserPermissions: () => ({}) }));

// oxlint-disable-next-line import/first -- the module under test must load after the mocks
import {
  changedValues,
  customerErrorMessage,
  formatPropertyValues,
  isEditableProperty,
  isValidUrl,
  propertyValueError,
  textToHtml,
} from "./helpers";

const member = (id: string) => (id === "u1" ? "Dana" : undefined);
const t = (key: string, params?: Record<string, unknown>) => (params ? `${key} ${JSON.stringify(params)}` : key);

describe("customer access in the navigation", () => {
  it("shows Customers to members and admins, never to guests", () => {
    const access = WORKSPACE_SIDEBAR_STATIC_NAVIGATION_ITEMS.customers.access;
    expect(access).toEqual([EUserWorkspaceRoles.ADMIN, EUserWorkspaceRoles.MEMBER]);
    expect(WORKSPACE_SETTINGS["customer-properties"].access).toEqual([EUserWorkspaceRoles.ADMIN]);
  });
});

describe("customer helpers", () => {
  it("names a refusal by its code, then by status, then generically", () => {
    expect(customerErrorMessage(t, new CustomerServiceError(400, { error: "x", code: "CUSTOMER_NAME_EXISTS" }))).toBe(
      "customers.errors.CUSTOMER_NAME_EXISTS"
    );
    expect(customerErrorMessage(t, new CustomerServiceError(403, { detail: "Forbidden" }))).toBe(
      "customers.errors.forbidden"
    );
    expect(customerErrorMessage(t, new CustomerServiceError(400, { error: "Plan: bad value." }))).toBe(
      "Plan: bad value."
    );
    expect(customerErrorMessage(t, new CustomerServiceError(500, { error: "Traceback" }))).toBe(
      "customers.errors.generic"
    );
    expect(customerErrorMessage(t, new Error("boom"))).toBe("customers.errors.generic");
  });

  it("turns plain text into escaped paragraphs", () => {
    expect(textToHtml("")).toBe("<p></p>");
    expect(textToHtml('a <b>\n"c" & d')).toBe("<p>a &lt;b&gt;</p><p>&quot;c&quot; &amp; d</p>");
  });

  it("accepts web addresses the way the API does", () => {
    expect(isValidUrl("https://acme.test/x")).toBe(true);
    expect(isValidUrl("acme.test")).toBe(true);
    expect(isValidUrl("acme")).toBe(false);
    expect(isValidUrl("javascript:alert(1)")).toBe(false);
    expect(isValidUrl("has space.test")).toBe(false);
  });

  it("checks required, number, email and URL values", () => {
    const required = makeProperty("p1", { display_name: "Plan", is_required: true });
    expect(propertyValueError(required, [" "])?.key).toBe("customers.form.validation.required");
    expect(propertyValueError(required, ["Pro"])).toBeNull();
    expect(propertyValueError(makeProperty("p2", { property_type: "DECIMAL" }), ["1.5"])).toBeNull();
    expect(propertyValueError(makeProperty("p2", { property_type: "DECIMAL" }), ["x"])?.key).toBe(
      "customers.form.validation.number_invalid"
    );
    expect(propertyValueError(makeProperty("p3", { property_type: "EMAIL" }), ["a@b"])?.key).toBe(
      "customers.form.validation.email_invalid"
    );
    expect(propertyValueError(makeProperty("p4", { property_type: "URL" }), ["nope"])?.key).toBe(
      "customers.form.validation.url_invalid"
    );
  });

  it("finds the values that changed, trimmed, and skips what the form does not edit", () => {
    const text = makeProperty("p1");
    const multi = makeProperty("p2", { is_multi: true });
    const file = makeProperty("p3", { property_type: "FILE" });
    expect(isEditableProperty(file)).toBe(false);
    expect(isEditableProperty(makeProperty("p4", { property_type: "RELATION", relation_type: "ISSUE" }))).toBe(false);
    expect(isEditableProperty(makeProperty("p5", { property_type: "RELATION", relation_type: "USER" }))).toBe(true);
    expect(
      changedValues(
        [text, multi, file],
        { p1: ["Same"], p2: ["a", "b"] },
        { p1: [" Same "], p2: ["a", " c", ""], p3: ["x"] }
      )
    ).toEqual({ p2: ["a", "c"] });
    expect(changedValues([text], { p1: ["Old"] }, { p1: [] })).toEqual({ p1: [] });
  });

  it("formats values for reading", () => {
    const tier = makeProperty("p1", { property_type: "OPTION", options: [makeOption("o1", "Gold")] });
    expect(formatPropertyValues(t, tier, ["o1", "gone"], member)).toBe("Gold");
    expect(formatPropertyValues(t, makeProperty("p2", { property_type: "BOOLEAN" }), ["True"], member)).toBe(
      "customers.value.yes"
    );
    expect(
      formatPropertyValues(t, makeProperty("p3", { property_type: "RELATION", relation_type: "USER" }), ["u1"], member)
    ).toBe("Dana");
    expect(formatPropertyValues(t, makeProperty("p4", { property_type: "DATETIME" }), ["2026-12-09"], member)).toBe(
      "Dec 09, 2026"
    );
    expect(formatPropertyValues(t, makeProperty("p5"), undefined, member)).toBe("");
  });
});
