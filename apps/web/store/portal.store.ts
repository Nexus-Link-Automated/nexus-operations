/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { action, makeObservable, observable, runInAction } from "mobx";
import { PortalAdminService } from "@plane/services";
import type { TWorkItemPortal, TWorkItemPortalComment } from "@plane/types";

/** A "Reply to customer" on an existing comment, waiting for the user to confirm it. */
export type TPendingPortalShare = {
  workspaceSlug: string;
  projectId: string;
  workItemId: string;
  commentId: string;
  customerRequestId: string;
  requestName: string;
  customerName: string;
};

/** The REST calls the store makes. `PortalAdminService` in the app; a fake in tests. */
export type TPortalStoreService = Pick<PortalAdminService, "workItemPortal" | "shareComment" | "unshareComment">;

export interface IPortalStore {
  /** The portal side of each work item loaded, by work item id. */
  workItemPortal: Record<string, TWorkItemPortal>;
  /** The request a new comment on a work item will be shared with ("Reply to customer"), by work item id. */
  replyTarget: Record<string, string | null>;
  /** An existing comment about to be shared: nothing is sent until `confirmShare`. */
  pendingShare: TPendingPortalShare | null;
  askToShare: (share: TPendingPortalShare) => void;
  cancelShare: () => void;
  /** Share the pending comment; it stays pending (dialog open) if that fails. */
  confirmShare: () => Promise<void>;
  fetchWorkItemPortal: (workspaceSlug: string, projectId: string, workItemId: string) => Promise<TWorkItemPortal>;
  commentShare: (workItemId: string, commentId: string) => TWorkItemPortalComment | undefined;
  setReplyTarget: (workItemId: string, customerRequestId: string | null) => void;
  shareComment: (
    workspaceSlug: string,
    projectId: string,
    workItemId: string,
    commentId: string,
    customerRequestId: string
  ) => Promise<void>;
  unshareComment: (workspaceSlug: string, projectId: string, workItemId: string, commentId: string) => Promise<void>;
}

/**
 * What the work item screens need from the customer portal: which comments a customer can read, where a "Reply to
 * customer" can go, and the choice made in the comment box. Empty for work items no portal customer is linked to.
 */
export class PortalStore implements IPortalStore {
  workItemPortal: Record<string, TWorkItemPortal> = {};
  replyTarget: Record<string, string | null> = {};
  pendingShare: TPendingPortalShare | null = null;

  constructor(private readonly service: TPortalStoreService = new PortalAdminService()) {
    makeObservable(this, {
      workItemPortal: observable,
      replyTarget: observable,
      pendingShare: observable.ref,
      askToShare: action,
      cancelShare: action,
      fetchWorkItemPortal: action,
      setReplyTarget: action,
      shareComment: action,
      unshareComment: action,
    });
  }

  fetchWorkItemPortal = async (workspaceSlug: string, projectId: string, workItemId: string) => {
    const data = await this.service.workItemPortal(workspaceSlug, projectId, workItemId);
    runInAction(() => {
      this.workItemPortal[workItemId] = data;
      const target = this.replyTarget[workItemId];
      if (target && !data.requests.some((request) => request.id === target)) this.replyTarget[workItemId] = null;
    });
    return data;
  };

  askToShare = (share: TPendingPortalShare) => {
    this.pendingShare = share;
  };

  cancelShare = () => {
    this.pendingShare = null;
  };

  confirmShare = async () => {
    const share = this.pendingShare;
    if (!share) return;
    await this.shareComment(
      share.workspaceSlug,
      share.projectId,
      share.workItemId,
      share.commentId,
      share.customerRequestId
    );
    runInAction(() => {
      if (this.pendingShare === share) this.pendingShare = null;
    });
  };

  commentShare = (workItemId: string, commentId: string) =>
    this.workItemPortal[workItemId]?.comments.find((row) => row.comment_id === commentId);

  setReplyTarget = (workItemId: string, customerRequestId: string | null) => {
    this.replyTarget[workItemId] = customerRequestId;
  };

  shareComment = async (
    workspaceSlug: string,
    projectId: string,
    workItemId: string,
    commentId: string,
    customerRequestId: string
  ) => {
    const row = await this.service.shareComment(workspaceSlug, projectId, workItemId, commentId, customerRequestId);
    runInAction(() => {
      const current = this.workItemPortal[workItemId];
      if (!current) return;
      current.comments = [...current.comments.filter((c) => c.comment_id !== commentId), row];
    });
  };

  unshareComment = async (workspaceSlug: string, projectId: string, workItemId: string, commentId: string) => {
    await this.service.unshareComment(workspaceSlug, projectId, workItemId, commentId);
    runInAction(() => {
      const current = this.workItemPortal[workItemId];
      if (!current) return;
      current.comments = current.comments.filter((c) => c.comment_id !== commentId);
    });
  };
}
