/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PortalServiceError } from "@plane/services";
import type { TIssueComment, TWorkItemPortal } from "@plane/types";
import { PortalStore } from "@/store/portal.store";

const mocks = vi.hoisted(() => ({
  store: undefined as unknown,
  role: 15,
  userId: "u1",
  setToast: vi.fn(),
}));

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) => (params ? `${key} ${JSON.stringify(params)}` : key),
  }),
}));
vi.mock("@plane/blocks/toast", () => ({ setToast: mocks.setToast }));
vi.mock("@/hooks/store/use-portal", () => ({ usePortal: () => mocks.store }));
vi.mock("@/hooks/store/user", () => ({
  useUser: () => ({ data: { id: mocks.userId } }),
  useUserPermissions: () => ({ getWorkspaceRoleByWorkspaceSlug: () => mocks.role }),
}));

// oxlint-disable-next-line import/first -- the module under test must load after the mocks
import {
  CommentPortalBadge,
  PortalShareConfirm,
  ReplyToCustomerControl,
  usePortalCommentMenuItems,
  useWorkItemPortal,
} from "./work-item-portal";

const t = (key: string, params?: Record<string, unknown>) => (params ? `${key} ${JSON.stringify(params)}` : key);

const portal = (overrides: Partial<TWorkItemPortal> = {}): TWorkItemPortal => ({
  can_reply: true,
  requests: [{ id: "r1", name: "Export fails", customer_id: "c1", customer_name: "Acme" }],
  comments: [],
  ...overrides,
});

const comment = (overrides: Partial<TIssueComment> = {}) =>
  ({
    id: "k1",
    issue: "w1",
    project: "p1",
    actor: "u1",
    actor_detail: { is_bot: false },
    workspace_detail: { slug: "acme", id: "ws", name: "Acme" },
    external_source: undefined,
    ...overrides,
  }) as unknown as TIssueComment;

function storeWith(data: TWorkItemPortal | null) {
  const service = {
    workItemPortal: vi.fn().mockResolvedValue(data ?? portal()),
    shareComment: vi.fn().mockResolvedValue({
      comment_id: "k1",
      customer_request_id: "r1",
      customer_request_name: "Export fails",
      source: "staff",
      author_name: "",
    }),
    unshareComment: vi.fn().mockResolvedValue(undefined),
  };
  const store = new PortalStore(service);
  if (data) store.workItemPortal.w1 = data;
  mocks.store = store;
  return { store, service };
}

describe("work item portal", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.role = 15;
    mocks.userId = "u1";
  });

  it("loads for members and not for guests", async () => {
    const { service } = storeWith(null);
    renderHook(() => useWorkItemPortal("acme", "p1", "w1"));
    await waitFor(() => expect(service.workItemPortal).toHaveBeenCalledWith("acme", "p1", "w1"));
    mocks.role = 5;
    const guest = storeWith(null);
    const { result } = renderHook(() => useWorkItemPortal("acme", "p1", "w1"));
    expect(guest.service.workItemPortal).not.toHaveBeenCalled();
    expect(result.current).toBeUndefined();
  });

  it("badges shared and portal comments only", () => {
    storeWith(
      portal({
        comments: [
          {
            comment_id: "k1",
            customer_request_id: "r1",
            customer_request_name: "Export fails",
            source: "staff",
            author_name: "",
          },
          {
            comment_id: "k2",
            customer_request_id: "r1",
            customer_request_name: "Export fails",
            source: "portal",
            author_name: "Ada",
          },
        ],
      })
    );
    const { rerender } = render(<CommentPortalBadge comment={comment()} />);
    expect(screen.getByText('portal.comments.shared {"request":"Export fails"}')).toBeTruthy();
    rerender(<CommentPortalBadge comment={comment({ id: "k2" })} />);
    expect(screen.getByText("portal.comments.from_portal")).toBeTruthy();
    rerender(<CommentPortalBadge comment={comment({ id: "k3" })} />);
    expect(screen.queryByText(/portal.comments/)).toBeNull();
  });

  it("offers the author 'Reply to customer' for each portal request, and shares only once confirmed", async () => {
    const { service, store } = storeWith(portal());
    render(<PortalShareConfirm workItemId="w1" />);
    const { result } = renderHook(() => usePortalCommentMenuItems(comment(), t));
    expect(result.current.map((item) => item.title)).toEqual([
      'portal.comments.share {"request":"Export fails","customer":"Acme"}',
    ]);
    // The menu item only asks: an internal comment is never shared on one click.
    act(() => result.current[0].action());
    expect(service.shareComment).not.toHaveBeenCalled();
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain('portal.comments.share_dialog.title {"customer":"Acme"}');
    expect(dialog.textContent).toContain('portal.comments.share_dialog.content {"request":"Export fails"}');

    // Cancel sends nothing.
    fireEvent.click(screen.getByRole("button", { name: "portal.cancel" }));
    await waitFor(() => expect(store.pendingShare).toBeNull());
    expect(service.shareComment).not.toHaveBeenCalled();

    act(() => result.current[0].action());
    fireEvent.click(await screen.findByRole("button", { name: "portal.comments.share_dialog.confirm" }));
    await waitFor(() => expect(service.shareComment).toHaveBeenCalledWith("acme", "p1", "w1", "k1", "r1"));
    await waitFor(() =>
      expect(mocks.setToast).toHaveBeenCalledWith(expect.objectContaining({ title: "portal.comments.toasts.shared" }))
    );
    expect(store.pendingShare).toBeNull();
    expect(store.commentShare("w1", "k1")?.source).toBe("staff");
  });

  it("keeps the dialog open and says why when the share is refused, and ignores other work items' shares", async () => {
    const { service, store } = storeWith(portal());
    service.shareComment.mockRejectedValueOnce(new PortalServiceError(403, { error: "no", code: "FORBIDDEN" }));
    render(<PortalShareConfirm workItemId="w1" />);
    act(() =>
      store.askToShare({
        workspaceSlug: "acme",
        projectId: "p1",
        workItemId: "other",
        commentId: "k9",
        customerRequestId: "r1",
        requestName: "Export fails",
        customerName: "Acme",
      })
    );
    expect(screen.queryByRole("alertdialog")).toBeNull();
    const { result } = renderHook(() => usePortalCommentMenuItems(comment(), t));
    act(() => result.current[0].action());
    fireEvent.click(await screen.findByRole("button", { name: "portal.comments.share_dialog.confirm" }));
    await waitFor(() =>
      expect(mocks.setToast).toHaveBeenCalledWith(
        expect.objectContaining({ type: "error", message: "portal.errors.FORBIDDEN" })
      )
    );
    expect(store.pendingShare?.commentId).toBe("k1");
    expect(store.commentShare("w1", "k1")).toBeUndefined();
  });

  it("offers nothing on someone else's, a bot's, or without the reply right", () => {
    storeWith(portal());
    mocks.userId = "someone-else";
    expect(renderHook(() => usePortalCommentMenuItems(comment(), t)).result.current).toEqual([]);
    mocks.userId = "u1";
    expect(
      renderHook(() => usePortalCommentMenuItems(comment({ actor_detail: { is_bot: true } as never }), t)).result
        .current
    ).toEqual([]);
    storeWith(portal({ can_reply: false }));
    expect(renderHook(() => usePortalCommentMenuItems(comment(), t)).result.current).toEqual([]);
  });

  it("offers 'Stop sharing' on a staff share", async () => {
    const { service } = storeWith(
      portal({
        comments: [
          {
            comment_id: "k1",
            customer_request_id: "r1",
            customer_request_name: "Export fails",
            source: "staff",
            author_name: "",
          },
        ],
      })
    );
    const { result } = renderHook(() => usePortalCommentMenuItems(comment(), t));
    expect(result.current.map((item) => item.key)).toEqual(["portal_unshare"]);
    result.current[0].action();
    await waitFor(() => expect(service.unshareComment).toHaveBeenCalledWith("acme", "p1", "w1", "k1"));
  });

  it("lets the comment box reply to the customer", () => {
    const { store } = storeWith(portal());
    render(<ReplyToCustomerControl workItemId="w1" />);
    const box = screen.getByRole("checkbox");
    expect(screen.getByText('portal.comments.reply_to {"customer":"Acme","request":"Export fails"}')).toBeTruthy();
    fireEvent.click(box);
    expect(store.replyTarget.w1).toBe("r1");
    fireEvent.click(box);
    expect(store.replyTarget.w1).toBeNull();
  });

  it("starts internal, and forgets the choice when the comment box goes away", () => {
    const { store } = storeWith(portal());
    const { unmount } = render(<ReplyToCustomerControl workItemId="w1" />);
    const box = screen.getByRole("checkbox");
    expect((box as HTMLInputElement).checked).toBe(false);
    fireEvent.click(box);
    expect(store.replyTarget.w1).toBe("r1");
    unmount();
    expect(store.replyTarget.w1).toBeNull();
    render(<ReplyToCustomerControl workItemId="w1" />);
    expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(false);
  });

  it("asks which request when there are several, and hides without the reply right", () => {
    const { store } = storeWith(
      portal({
        requests: [
          { id: "r1", name: "Export fails", customer_id: "c1", customer_name: "Acme" },
          { id: "r2", name: "Same bug", customer_id: "c2", customer_name: "Globex" },
        ],
      })
    );
    const { unmount } = render(<ReplyToCustomerControl workItemId="w1" />);
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.change(screen.getByRole("combobox", { name: "portal.comments.reply_request" }), {
      target: { value: "r2" },
    });
    expect(store.replyTarget.w1).toBe("r2");
    unmount();
    storeWith(portal({ can_reply: false }));
    const { container } = render(<ReplyToCustomerControl workItemId="w1" />);
    expect(container.innerHTML).toBe("");
  });
});
