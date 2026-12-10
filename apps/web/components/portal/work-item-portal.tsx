/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect } from "react";
import { observer } from "mobx-react";
// plane imports
import { GlobeOutline } from "@makeplane/propel/icons";
import { setToast } from "@plane/blocks/toast";
import type { TContextMenuItem } from "@plane/blocks/context-menu";
import { useTranslation } from "@plane/i18n";
import type { TIssueComment } from "@plane/types";
// hooks
import { useCustomerAccess } from "@/components/customers/helpers";
import { usePortal } from "@/hooks/store/use-portal";
import { useUser } from "@/hooks/store/user";
// local imports
import { portalErrorMessage } from "./helpers";

type TTranslate = (key: string, params?: Record<string, unknown>) => string;

/** Load the work item's portal side once, for workspace members and admins (guests have no access to customers). */
export const useWorkItemPortal = (workspaceSlug: string, projectId: string, workItemId: string) => {
  const { canUse } = useCustomerAccess(workspaceSlug);
  const { fetchWorkItemPortal, workItemPortal } = usePortal();
  useEffect(() => {
    if (!canUse || !workspaceSlug || !projectId || !workItemId) return;
    // A work item no portal customer is linked to answers with nothing to show; failures show nothing either.
    fetchWorkItemPortal(workspaceSlug, projectId, workItemId).catch(() => undefined);
  }, [canUse, fetchWorkItemPortal, workspaceSlug, projectId, workItemId]);
  return canUse ? workItemPortal[workItemId] : undefined;
};

/** "Shared with Acme" on a comment its customer reads in the portal, or "From the portal". */
export const CommentPortalBadge = observer(function CommentPortalBadge(props: { comment: TIssueComment }) {
  const { comment } = props;
  const { t } = useTranslation();
  const { commentShare } = usePortal();
  const share = commentShare(comment.issue, comment.id);
  if (!share) return null;
  const label =
    share.source === "portal"
      ? t("portal.comments.from_portal")
      : t("portal.comments.shared", { request: share.customer_request_name });
  return (
    <span
      className="ml-1.5 inline-flex items-center gap-1 rounded-sm bg-layer-2 px-1.5 py-0.5 text-caption-sm-medium text-secondary"
      title={t("portal.comments.visible_help", { request: share.customer_request_name })}
    >
      <GlobeOutline className="size-3" aria-hidden />
      {label}
    </span>
  );
});

/** The comment menu's "Reply to customer: <request>" (one item per portal request) or "Stop sharing". */
export const usePortalCommentMenuItems = (comment: TIssueComment, t: TTranslate): TContextMenuItem[] => {
  const { workItemPortal, shareComment, unshareComment } = usePortal();
  const { data: currentUser } = useUser();
  const portal = workItemPortal[comment.issue];
  const workspaceSlug = comment.workspace_detail?.slug;
  if (!portal?.can_reply || !workspaceSlug || comment.actor_detail?.is_bot) return [];
  const share = portal.comments.find((row) => row.comment_id === comment.id);
  const run = (work: Promise<void>, success: string) =>
    work
      .then(() => setToast({ type: "success", title: t(success) }))
      .catch((error: unknown) =>
        setToast({ type: "error", title: t("portal.comments.toasts.failed"), message: portalErrorMessage(t, error) })
      );
  if (share) {
    if (share.source !== "staff") return [];
    return [
      {
        key: "portal_unshare",
        title: t("portal.comments.unshare"),
        icon: GlobeOutline,
        action: () =>
          void run(
            unshareComment(workspaceSlug, comment.project, comment.issue, comment.id),
            "portal.comments.toasts.unshared"
          ),
      },
    ];
  }
  // Someone else's comment: only project admins may share it, and the API says so if not; offer it to its author.
  if (currentUser?.id !== comment.actor) return [];
  return portal.requests.map((request) => ({
    key: `portal_share_${request.id}`,
    title: t("portal.comments.share", { request: request.name, customer: request.customer_name }),
    icon: GlobeOutline,
    action: () =>
      void run(
        shareComment(workspaceSlug, comment.project, comment.issue, comment.id, request.id),
        "portal.comments.toasts.shared"
      ),
  }));
};

/** Under the comment box: send the next comment to the customer as well ("Reply to customer"). */
export const ReplyToCustomerControl = observer(function ReplyToCustomerControl(props: { workItemId: string }) {
  const { workItemId } = props;
  const { t } = useTranslation();
  const { workItemPortal, replyTarget, setReplyTarget } = usePortal();
  const portal = workItemPortal[workItemId];
  if (!portal?.can_reply || portal.requests.length === 0) return null;
  const target = replyTarget[workItemId] ?? null;
  const single = portal.requests.length === 1 ? portal.requests[0] : null;
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 text-body-xs-regular text-secondary">
      <label className="flex items-center gap-2">
        <input
          type="checkbox"
          checked={!!target}
          onChange={(event) => setReplyTarget(workItemId, event.target.checked ? portal.requests[0].id : null)}
        />
        {single
          ? t("portal.comments.reply_to", { customer: single.customer_name, request: single.name })
          : t("portal.comments.reply_to_customer")}
      </label>
      {!single && target && (
        <select
          aria-label={t("portal.comments.reply_request")}
          className="rounded-sm border border-subtle bg-surface-1 px-2 py-1"
          value={target}
          onChange={(event) => setReplyTarget(workItemId, event.target.value)}
        >
          {portal.requests.map((request) => (
            <option key={request.id} value={request.id}>
              {request.customer_name}: {request.name}
            </option>
          ))}
        </select>
      )}
      {target && <span className="text-tertiary">{t("portal.comments.reply_help")}</span>}
    </div>
  );
});
