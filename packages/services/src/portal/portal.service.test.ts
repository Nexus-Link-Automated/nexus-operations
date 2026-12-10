/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { describe, expect, it, vi } from "vitest";
import {
  PortalServiceError,
  consumeSignInToken,
  isSignedOut,
  portalErrorKey,
  portalRequestProblems,
  portalStatusKey,
  toPortalError,
  tokenFromHash,
} from "./helpers";
import { PortalAdminService } from "./portal-admin.service";
import { PortalService } from "./portal.service";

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

const WS = "/api/workspaces/acme";

describe("PortalAdminService", () => {
  it("reads and changes the workspace portal", async () => {
    const service = new PortalAdminService("http://api");
    const { get, patch } = spied(service);
    get.mockResolvedValue({ data: { enabled: false } });
    patch.mockResolvedValue({ data: { enabled: true } });
    expect(await service.settings("acme")).toEqual({ enabled: false });
    expect(get).toHaveBeenLastCalledWith(`${WS}/portal-settings/`);
    expect(await service.updateSettings("acme", { enabled: true, intake_project_id: null })).toEqual({
      enabled: true,
    });
    expect(patch).toHaveBeenLastCalledWith(`${WS}/portal-settings/`, { enabled: true, intake_project_id: null });
  });

  it("manages a customer's portal and contacts", async () => {
    const service = new PortalAdminService("http://api");
    const { get, post, patch, remove } = spied(service);
    const base = `${WS}/customers/c1/portal/`;
    get.mockResolvedValue({ data: { enabled: true, contacts: [] } });
    post.mockResolvedValue({ data: { id: "p1" } });
    patch.mockResolvedValue({ data: { id: "p1" } });
    remove.mockResolvedValue({ status: 204 });

    await service.customerPortal("acme", "c1");
    expect(get).toHaveBeenLastCalledWith(base);
    await service.setCustomerPortal("acme", "c1", false);
    expect(patch).toHaveBeenLastCalledWith(base, { enabled: false });
    await service.addContact("acme", "c1", { email: "ada@acme.test", name: "Ada", invite: true });
    expect(post).toHaveBeenLastCalledWith(`${base}contacts/`, { email: "ada@acme.test", name: "Ada", invite: true });
    await service.updateContact("acme", "c1", "p1", { is_active: false });
    expect(patch).toHaveBeenLastCalledWith(`${base}contacts/p1/`, { is_active: false });
    await service.inviteContact("acme", "c1", "p1");
    expect(post).toHaveBeenLastCalledWith(`${base}contacts/p1/invite/`, {});
    expect(await service.removeContact("acme", "c1", "p1")).toBeUndefined();
    expect(remove).toHaveBeenLastCalledWith(`${base}contacts/p1/`);
  });

  it("shares and unshares a work item comment", async () => {
    const service = new PortalAdminService("http://api");
    const { get, post, remove } = spied(service);
    const base = `${WS}/projects/p1/work-items/w1/portal/`;
    get.mockResolvedValue({ data: { can_reply: true, requests: [], comments: [] } });
    post.mockResolvedValue({ data: { comment_id: "k1", source: "staff" } });
    remove.mockResolvedValue({ status: 204 });
    expect((await service.workItemPortal("acme", "p1", "w1")).can_reply).toBe(true);
    expect(get).toHaveBeenLastCalledWith(base);
    await service.shareComment("acme", "p1", "w1", "k1", "r1");
    expect(post).toHaveBeenLastCalledWith(`${base}comments/k1/`, { customer_request_id: "r1" });
    await service.unshareComment("acme", "p1", "w1", "k1");
    expect(remove).toHaveBeenLastCalledWith(`${base}comments/k1/`);
  });

  it("throws the API's refusal", async () => {
    const service = new PortalAdminService("http://api");
    const { post } = spied(service);
    post.mockRejectedValue({ response: { status: 409, data: { error: "Exists.", code: "CONTACT_EXISTS" } } });
    const error = await service.addContact("acme", "c1", { email: "x@y.z" }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PortalServiceError);
    expect([(error as PortalServiceError).status, (error as PortalServiceError).code]).toEqual([409, "CONTACT_EXISTS"]);
  });
});

describe("PortalService", () => {
  it("signs in with a link token and sends the CSRF token on writes only", async () => {
    const portal = new PortalService("k3y/x", "http://api");
    const { get, post } = spied(portal);
    const base = "/api/portal/k3y%2Fx/";
    post.mockResolvedValueOnce({ data: { message: "If this address is registered, we sent a sign-in link to it." } });
    await portal.requestLink("ada@acme.test");
    expect(post).toHaveBeenLastCalledWith(`${base}auth/link/`, { email: "ada@acme.test" });

    // Before sign-in there is no token to send.
    post.mockResolvedValueOnce({ data: { id: "r1" } });
    await portal.createRequest("Early", "");
    expect(post).toHaveBeenLastCalledWith(`${base}requests/`, { title: "Early", description: "" }, {});

    post.mockResolvedValueOnce({ data: { csrf_token: "c1", contact: { name: "Ada" } } });
    expect((await portal.verify("tok")).contact.name).toBe("Ada");
    expect(post).toHaveBeenLastCalledWith(`${base}auth/verify/`, { token: "tok" });

    post.mockResolvedValueOnce({ data: { id: "r2" } });
    await portal.createRequest("Broken export", "Since Monday");
    expect(post).toHaveBeenLastCalledWith(
      `${base}requests/`,
      { title: "Broken export", description: "Since Monday" },
      { headers: { "X-Portal-CSRF": "c1" } }
    );
    post.mockResolvedValueOnce({ data: { id: "m1" } });
    await portal.addComment("r2", "Any news?");
    expect(post).toHaveBeenLastCalledWith(
      `${base}requests/r2/comments/`,
      { body: "Any news?" },
      { headers: { "X-Portal-CSRF": "c1" } }
    );

    // A fresh `me` replaces the token.
    get.mockResolvedValueOnce({ data: { csrf_token: "c2" } });
    await portal.me();
    expect(get).toHaveBeenLastCalledWith(`${base}me/`);
    post.mockResolvedValueOnce({ data: {} });
    await portal.addComment("r2", "Again");
    expect(post).toHaveBeenLastCalledWith(
      `${base}requests/r2/comments/`,
      { body: "Again" },
      {
        headers: { "X-Portal-CSRF": "c2" },
      }
    );

    post.mockResolvedValueOnce({ status: 204 });
    await portal.logout();
    post.mockResolvedValueOnce({ data: {} });
    await portal.addComment("r2", "After logout");
    expect(post).toHaveBeenLastCalledWith(`${base}requests/r2/comments/`, { body: "After logout" }, {});
  });

  it("forgets the CSRF token even when the sign-out call fails, and says it failed", async () => {
    const portal = new PortalService("k3y", "http://api");
    const { get, post } = spied(portal);
    get.mockResolvedValueOnce({ data: { csrf_token: "c1" } });
    await portal.me();
    post.mockRejectedValueOnce({ response: { status: 500, data: {} } });
    await expect(portal.logout()).rejects.toMatchObject({ status: 500 });
    post.mockResolvedValueOnce({ data: {} });
    await portal.addComment("r1", "After a failed logout");
    expect(post).toHaveBeenLastCalledWith(
      "/api/portal/k3y/requests/r1/comments/",
      { body: "After a failed logout" },
      {}
    );
  });

  it("reads requests, a request and its comments", async () => {
    const portal = new PortalService("key", "http://api");
    const { get } = spied(portal);
    get.mockResolvedValue({ data: { results: [], total: 0, next_offset: null } });
    await portal.requests();
    expect(get).toHaveBeenLastCalledWith("/api/portal/key/requests/", {});
    await portal.requests(50);
    expect(get).toHaveBeenLastCalledWith("/api/portal/key/requests/", { params: { offset: 50 } });
    await portal.getRequest("r1");
    expect(get).toHaveBeenLastCalledWith("/api/portal/key/requests/r1/");
    await portal.comments("r1");
    expect(get).toHaveBeenLastCalledWith("/api/portal/key/requests/r1/comments/");
    await portal.branding();
    expect(get).toHaveBeenLastCalledWith("/api/portal/key/");
  });

  it("attaches a file: checked by the API, uploaded to storage, then confirmed", async () => {
    const portal = new PortalService("key", "http://api");
    const { get, post, patch } = spied(portal);
    get.mockResolvedValueOnce({ data: { csrf_token: "c1" } });
    await portal.me();
    const upload = { url: "https://storage.test/b", fields: { key: "k" } };
    post.mockResolvedValueOnce({ data: { attachment: { id: "a1" }, upload_data: upload } });
    patch.mockResolvedValueOnce({ data: { id: "a1", name: "shot.png" } });
    const send = vi.fn().mockResolvedValue(undefined);
    const file = new File(["x"], "shot.png", { type: "image/png" });
    expect((await portal.addAttachment("r1", file, send)).name).toBe("shot.png");
    expect(post).toHaveBeenLastCalledWith(
      "/api/portal/key/requests/r1/attachments/",
      { name: "shot.png", type: "image/png", size: 1 },
      { headers: { "X-Portal-CSRF": "c1" } }
    );
    expect(send).toHaveBeenCalledWith(upload, file);
    expect(patch).toHaveBeenLastCalledWith(
      "/api/portal/key/requests/r1/attachments/a1/",
      {},
      {
        headers: { "X-Portal-CSRF": "c1" },
      }
    );
    expect(portal.attachmentUrl("r1", "a1")).toBe("http://api/api/portal/key/requests/r1/attachments/a1/");
    get.mockResolvedValueOnce({ data: [] });
    expect(await portal.attachments("r1")).toEqual([]);
    expect(get).toHaveBeenLastCalledWith("/api/portal/key/requests/r1/attachments/");
  });

  it("does not confirm an upload that failed", async () => {
    const portal = new PortalService("key", "http://api");
    const { post, patch } = spied(portal);
    post.mockResolvedValueOnce({ data: { attachment: { id: "a1" }, upload_data: { url: "u", fields: {} } } });
    const send = vi.fn().mockRejectedValue(new PortalServiceError(403, {}));
    await expect(portal.addAttachment("r1", new File(["x"], "a.png"), send)).rejects.toBeInstanceOf(PortalServiceError);
    expect(patch).not.toHaveBeenCalled();
  });

  it("throws signed-out refusals the pages can recognise", async () => {
    const portal = new PortalService("key", "http://api");
    const { get } = spied(portal);
    get.mockRejectedValue({ response: { status: 401, data: { detail: "Not signed in." } } });
    const error = await portal.me().catch((e: unknown) => e);
    expect(isSignedOut(error)).toBe(true);
    expect(isSignedOut(new PortalServiceError(404, {}))).toBe(false);
    expect(isSignedOut(new Error("x"))).toBe(false);
  });
});

describe("PortalService.checkAttachment", () => {
  const url = "http://api/api/portal/k3y/requests/r1/attachments/a1/";
  const answer = ({ payload, ...init }: { type?: ResponseType; status: number; payload?: unknown }) =>
    vi.fn().mockResolvedValue({
      type: "basic",
      json: () => Promise.resolve(payload),
      ...init,
    } as unknown as Response);

  it("lets the browser go when the API redirects to storage", async () => {
    const portal = new PortalService("k3y", "http://api");
    const fetcher = answer({ type: "opaqueredirect", status: 0 });
    await expect(portal.checkAttachment("r1", "a1", fetcher)).resolves.toBeUndefined();
    expect(fetcher).toHaveBeenCalledWith(url, { credentials: "include", redirect: "manual" });
  });

  it("throws the refusal: storage down, signed out, gone, offline", async () => {
    const portal = new PortalService("k3y", "http://api");
    await expect(
      portal.checkAttachment("r1", "a1", answer({ status: 503, payload: { error: "later", code: "FILE_UNAVAILABLE" } }))
    ).rejects.toMatchObject({ status: 503, code: "FILE_UNAVAILABLE" });
    const signedOut = await portal
      .checkAttachment("r1", "a1", answer({ status: 401, payload: { detail: "no" } }))
      .catch((error: unknown) => error);
    expect(isSignedOut(signedOut)).toBe(true);
    await expect(portal.checkAttachment("r1", "a1", answer({ status: 404 }))).rejects.toMatchObject({
      status: 404,
    });
    await expect(
      portal.checkAttachment("r1", "a1", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")))
    ).rejects.toMatchObject({ status: 0 });
  });
});

describe("portal helpers", () => {
  it("maps statuses to i18n keys", () => {
    expect(portalStatusKey("in_progress")).toBe("portal.status.in_progress");
    expect(portalStatusKey("done")).toBe("portal.status.done");
    expect(portalStatusKey("Doing")).toBe("portal.status.received");
  });

  it("reads the token from the link fragment only when it looks like one", () => {
    expect(tokenFromHash("#token=abcDEF_123-xyz")).toBe("abcDEF_123-xyz");
    expect(tokenFromHash("token=abcDEF_123-xyz&x=1")).toBe("abcDEF_123-xyz");
    expect(tokenFromHash("#token=short")).toBeNull();
    expect(tokenFromHash("#token=<script>alert(1)</script>")).toBeNull();
    expect(tokenFromHash("")).toBeNull();
  });

  it("takes the sign-in token from the landing page's fragment and wipes it from the address bar", () => {
    const win = (pathname: string, hash: string) => ({
      location: { pathname, hash, search: "" },
      history: { state: { key: "k", idx: 3 }, replaceState: vi.fn() },
    });
    const landing = win("/spaces/portal/k3y/verify", "#token=abcDEF_123-xyz");
    expect(consumeSignInToken(landing)).toBe("abcDEF_123-xyz");
    // Same entry, the router's state kept, no fragment left.
    expect(landing.history.replaceState).toHaveBeenCalledWith({ key: "k", idx: 3 }, "", "/spaces/portal/k3y/verify");

    // A malformed token is wiped too, and nothing is returned.
    const junk = win("/portal/k3y/verify/", "#token=<script>");
    expect(consumeSignInToken(junk)).toBeNull();
    expect(junk.history.replaceState).toHaveBeenCalledWith({ key: "k", idx: 3 }, "", "/portal/k3y/verify/");

    // Other pages and fragment-less visits are left alone.
    const other = win("/portal/k3y/requests/r1", "#token=abcDEF_123-xyz");
    expect(consumeSignInToken(other)).toBeNull();
    expect(other.history.replaceState).not.toHaveBeenCalled();
    const bare = win("/portal/k3y/verify", "");
    expect(consumeSignInToken(bare)).toBeNull();
    expect(bare.history.replaceState).not.toHaveBeenCalled();
  });

  it("checks a new request before sending it", () => {
    expect(portalRequestProblems(" ", "")).toEqual({ title: "required" });
    expect(portalRequestProblems("x".repeat(256), "x".repeat(20001))).toEqual({
      title: "too_long",
      description: "too_long",
    });
    expect(portalRequestProblems("Fine", "")).toEqual({});
  });

  it("explains rate limits, storage outages and network failures in the portal's words", () => {
    expect(portalErrorKey(new PortalServiceError(429, { code: "INVITE_LIMIT" }))).toBe(
      "portal.errors.too_many_requests"
    );
    expect(portalErrorKey(new PortalServiceError(429, { detail: "Request was throttled." }))).toBe(
      "portal.errors.too_many_requests"
    );
    expect(portalErrorKey(new PortalServiceError(503, { code: "UPLOAD_UNAVAILABLE" }))).toBe(
      "portal.attachments.upload_unavailable"
    );
    expect(portalErrorKey(new PortalServiceError(503, { code: "FILE_UNAVAILABLE" }))).toBe(
      "portal.attachments.file_unavailable"
    );
    expect(portalErrorKey(toPortalError(new Error("offline")))).toBe("portal.errors.network");
    expect(portalErrorKey(new Error("boom"))).toBe("portal.errors.network");
    // Anything else keeps the API's own message.
    expect(portalErrorKey(new PortalServiceError(400, { code: "TITLE_REQUIRED" }))).toBeNull();
  });

  it("keeps network failures recognisable", () => {
    const offline = toPortalError(new Error("offline"));
    expect([offline.status, offline.code]).toEqual([0, null]);
    expect(offline.message).toContain("network error");
  });
});
