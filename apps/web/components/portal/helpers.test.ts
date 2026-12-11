/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { describe, expect, it } from "vitest";
import { PortalServiceError } from "@plane/services";
import { WORKSPACE_SETTINGS } from "@plane/constants";
import { EUserWorkspaceRoles } from "@plane/types";
import { contactProblems, logoUrlProblem, portalAuthorName, portalErrorMessage } from "./helpers";

const t = (key: string, params?: Record<string, unknown>) => (params ? `${key} ${JSON.stringify(params)}` : key);

describe("portal helpers", () => {
  it("explains known refusals and passes others through", () => {
    expect(portalErrorMessage(t, new PortalServiceError(409, { code: "CONTACT_EXISTS" }))).toBe(
      "portal.errors.CONTACT_EXISTS"
    );
    expect(portalErrorMessage(t, new PortalServiceError(403, {}))).toBe("portal.errors.FORBIDDEN");
    expect(portalErrorMessage(t, new PortalServiceError(429, { code: "INVITE_LIMIT" }))).toBe(
      "portal.errors.INVITE_LIMIT"
    );
    expect(portalErrorMessage(t, new PortalServiceError(429, { detail: "Request was throttled." }))).toBe(
      "portal.errors.too_many_requests"
    );
    expect(portalErrorMessage(t, new PortalServiceError(0, undefined))).toBe("portal.errors.network");
    expect(portalErrorMessage(t, new PortalServiceError(400, { error: "Something specific." }))).toBe(
      "Something specific."
    );
    expect(portalErrorMessage(t, new Error("boom"))).toBe("portal.errors.network");
  });

  it("checks a new contact", () => {
    expect(contactProblems("", "")).toEqual({ email: "portal.contacts.errors.email_required" });
    expect(contactProblems("a@b", "")).toEqual({ email: "portal.contacts.errors.email_invalid" });
    expect(contactProblems("a@b.test", "x".repeat(256))).toEqual({ name: "portal.contacts.errors.name_too_long" });
    expect(contactProblems(" a@b.test ", "Ada")).toEqual({});
  });

  it("accepts only https logos", () => {
    expect(logoUrlProblem("")).toBeNull();
    expect(logoUrlProblem("https://cdn.test/l.png")).toBeNull();
    expect(logoUrlProblem("http://cdn.test/l.png")).toBe("portal.settings.errors.logo_https");
    expect(logoUrlProblem("javascript:alert(1)")).toBe("portal.settings.errors.logo_https");
    expect(logoUrlProblem("not a url")).toBe("portal.settings.errors.logo_https");
  });

  it("names portal comments after their contact", () => {
    const portal = {
      can_reply: true,
      requests: [],
      comments: [
        {
          comment_id: "k1",
          customer_request_id: "r1",
          customer_request_name: "R",
          source: "portal" as const,
          author_name: "Ada",
        },
      ],
    };
    const bot = { actor_detail: { is_bot: true }, external_source: "portal" };
    expect(portalAuthorName(t, { id: "k1", ...bot }, portal)).toBe('portal.comments.author {"name":"Ada"}');
    expect(portalAuthorName(t, { id: "k2", ...bot }, portal)).toBe(
      'portal.comments.author {"name":"portal.comments.customer"}'
    );
    expect(
      portalAuthorName(t, { id: "k1", actor_detail: { is_bot: false }, external_source: "portal" }, portal)
    ).toBeNull();
    expect(
      portalAuthorName(t, { id: "k1", actor_detail: { is_bot: true }, external_source: undefined }, portal)
    ).toBeNull();
  });

  it("puts the portal settings in the admin-only features group", () => {
    expect(WORKSPACE_SETTINGS["customer-portal"].access).toEqual([EUserWorkspaceRoles.ADMIN]);
    expect(WORKSPACE_SETTINGS["customer-portal"].href).toBe("/settings/customer-portal");
  });
});
