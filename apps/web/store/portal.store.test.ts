/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { describe, expect, it, vi } from "vitest";
import type { TWorkItemPortal } from "@plane/types";
import { PortalStore } from "./portal.store";

const portal = (overrides: Partial<TWorkItemPortal> = {}): TWorkItemPortal => ({
  can_reply: true,
  requests: [{ id: "r1", name: "Export fails", customer_id: "c1", customer_name: "Acme" }],
  comments: [],
  ...overrides,
});

const fakeService = () => ({
  workItemPortal: vi.fn().mockResolvedValue(portal()),
  shareComment: vi.fn().mockResolvedValue({
    comment_id: "k1",
    customer_request_id: "r1",
    customer_request_name: "Export fails",
    source: "staff",
    author_name: "",
  }),
  unshareComment: vi.fn().mockResolvedValue(undefined),
});

describe("PortalStore", () => {
  it("loads a work item's portal side and shares and unshares comments", async () => {
    const service = fakeService();
    const store = new PortalStore(service);
    await store.fetchWorkItemPortal("acme", "p1", "w1");
    expect(service.workItemPortal).toHaveBeenCalledWith("acme", "p1", "w1");
    expect(store.workItemPortal.w1.requests[0].customer_name).toBe("Acme");
    expect(store.commentShare("w1", "k1")).toBeUndefined();

    await store.shareComment("acme", "p1", "w1", "k1", "r1");
    expect(service.shareComment).toHaveBeenCalledWith("acme", "p1", "w1", "k1", "r1");
    expect(store.commentShare("w1", "k1")?.source).toBe("staff");

    await store.unshareComment("acme", "p1", "w1", "k1");
    expect(service.unshareComment).toHaveBeenCalledWith("acme", "p1", "w1", "k1");
    expect(store.commentShare("w1", "k1")).toBeUndefined();
  });

  it("keeps a reply choice only while its request is still offered", async () => {
    const service = fakeService();
    const store = new PortalStore(service);
    store.setReplyTarget("w1", "r1");
    await store.fetchWorkItemPortal("acme", "p1", "w1");
    expect(store.replyTarget.w1).toBe("r1");
    service.workItemPortal.mockResolvedValue(portal({ requests: [] }));
    await store.fetchWorkItemPortal("acme", "p1", "w1");
    expect(store.replyTarget.w1).toBeNull();
  });

  it("leaves the store unchanged when a share is refused", async () => {
    const service = fakeService();
    service.shareComment.mockRejectedValue(new Error("403"));
    const store = new PortalStore(service);
    await store.fetchWorkItemPortal("acme", "p1", "w1");
    await expect(store.shareComment("acme", "p1", "w1", "k1", "r1")).rejects.toThrow("403");
    expect(store.workItemPortal.w1.comments).toEqual([]);
  });

  it("sends nothing until a pending share is confirmed, and keeps it pending when refused", async () => {
    const service = fakeService();
    const store = new PortalStore(service);
    await store.fetchWorkItemPortal("acme", "p1", "w1");
    const share = {
      workspaceSlug: "acme",
      projectId: "p1",
      workItemId: "w1",
      commentId: "k1",
      customerRequestId: "r1",
      requestName: "Export fails",
      customerName: "Acme",
    };
    store.askToShare(share);
    expect(store.pendingShare).toEqual(share);
    store.cancelShare();
    expect(store.pendingShare).toBeNull();
    expect(service.shareComment).not.toHaveBeenCalled();

    service.shareComment.mockRejectedValueOnce(new Error("403"));
    store.askToShare(share);
    await expect(store.confirmShare()).rejects.toThrow("403");
    expect(store.pendingShare).toEqual(share);
    expect(store.commentShare("w1", "k1")).toBeUndefined();

    await store.confirmShare();
    expect(service.shareComment).toHaveBeenLastCalledWith("acme", "p1", "w1", "k1", "r1");
    expect(store.pendingShare).toBeNull();
    expect(store.commentShare("w1", "k1")?.source).toBe("staff");
  });
});
