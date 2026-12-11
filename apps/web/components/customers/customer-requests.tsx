/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useCallback, useEffect, useState } from "react";
import { observer } from "mobx-react";
import Link from "next/link";
// plane imports
import { Button } from "@makeplane/propel/components/button";
import { IconButton } from "@makeplane/propel/components/icon-button";
import { Icon } from "@makeplane/propel/components/icon";
import { CloseOutline } from "@makeplane/propel/icons";
import { ConfirmDialog } from "@plane/blocks/dialog";
import { setToast } from "@plane/blocks/toast";
import { useTranslation } from "@plane/i18n";
import type { TCustomerRequest } from "@plane/types";
import { calculateTimeAgo } from "@plane/utils";
// hooks
import { useCustomer } from "@/hooks/store/use-customer";
import { CustomerRequestSlaBadge } from "@/components/sla/customer-request-sla-badge";
import { useCustomerRequestTimers } from "@/components/sla/use-customer-request-timers";
// local imports
import { ConvertRequestDialog } from "./convert-request-dialog";
import { customerErrorMessage, isValidUrl } from "./helpers";
import { LinkWorkItemsModal } from "./link-work-items-modal";
import { CustomerRequestFormDialog } from "./request-form-dialog";

type Props = {
  workspaceSlug: string;
  customerId: string;
  /** Show each request's SLA status (workspace admins, who may read the timers). */
  showSla?: boolean;
};

type TDialog = { kind: "create" } | { kind: "edit" | "delete" | "convert" | "link"; request: TCustomerRequest };

/**
 * A customer's requests, newest first: each with its link, description and the work items made or linked for it.
 * Members and admins add, change and delete requests, turn one into a new work item in a project, link existing work
 * items to it and unlink them. With `showSla`, each request shows its SLA timer's most urgent clock.
 */
export const CustomerRequests = observer(function CustomerRequests({
  workspaceSlug,
  customerId,
  showSla = false,
}: Props) {
  const { t } = useTranslation();
  const {
    requestsMap,
    workItemsMap,
    fetchRequests,
    fetchWorkItems,
    createRequest,
    updateRequest,
    removeRequest,
    convertRequest,
    linkWorkItems,
    unlinkWorkItem,
  } = useCustomer();
  const [loadFailed, setLoadFailed] = useState(false);
  const [dialog, setDialog] = useState<TDialog | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const requests = requestsMap[customerId];
  const workItems = workItemsMap[customerId] ?? [];
  const slaTimers = useCustomerRequestTimers(
    workspaceSlug,
    customerId,
    showSla,
    (requests ?? []).map((request) => request.id).join(",")
  );

  const load = useCallback(() => {
    setLoadFailed(false);
    fetchRequests(workspaceSlug, customerId).catch(() => setLoadFailed(true));
    fetchWorkItems(workspaceSlug, customerId).catch(() => undefined);
  }, [fetchRequests, fetchWorkItems, workspaceSlug, customerId]);

  useEffect(() => {
    load();
  }, [load]);

  const handleDelete = async (request: TCustomerRequest) => {
    setIsDeleting(true);
    try {
      await removeRequest(workspaceSlug, customerId, request.id);
      setToast({ type: "success", title: t("customers.requests.toasts.deleted") });
      setDialog(null);
    } catch (error) {
      setToast({
        type: "error",
        title: t("customers.requests.toasts.delete_failed"),
        message: customerErrorMessage(t, error),
      });
    } finally {
      setIsDeleting(false);
    }
  };

  const handleUnlink = async (request: TCustomerRequest, workItemId: string) => {
    try {
      await unlinkWorkItem(workspaceSlug, customerId, workItemId, request.id);
      setToast({ type: "success", title: t("customers.requests.toasts.unlinked") });
    } catch (error) {
      setToast({
        type: "error",
        title: t("customers.requests.toasts.unlink_failed"),
        message: customerErrorMessage(t, error),
      });
    }
  };

  const action = (request: TCustomerRequest, kind: "edit" | "delete" | "convert" | "link", label: string) => (
    <Button
      variant="secondary"
      size="sm"
      stretch="auto"
      label={label}
      aria-label={`${label}: ${request.name}`}
      onClick={() => setDialog({ kind, request })}
    />
  );

  const deleting = dialog?.kind === "delete" ? dialog.request : null;

  return (
    <section className="flex flex-col gap-4" aria-label={t("customers.detail.tabs.requests")}>
      <div className="flex justify-end">
        <Button
          variant="primary"
          size="md"
          stretch="auto"
          label={t("customers.requests.add")}
          onClick={() => setDialog({ kind: "create" })}
        />
      </div>
      {loadFailed && (
        <p role="alert" className="text-body-xs-regular text-danger-primary">
          {t("customers.requests.load_failed")}
        </p>
      )}
      {requests && requests.length === 0 && (
        <p className="rounded-lg border border-subtle bg-surface-1 px-4 py-10 text-center text-body-sm-regular text-tertiary">
          {t("customers.requests.empty")}
        </p>
      )}
      {requests && requests.length > 0 && (
        <ul className="flex flex-col gap-3">
          {requests.map((request) => {
            const linked = request.work_item_ids
              .map((id) => workItems.find((item) => item.id === id))
              .filter((item) => !!item);
            return (
              <li
                key={request.id}
                data-testid="customer-request"
                className="flex flex-col gap-2 rounded-lg border border-subtle px-4 py-3"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="truncate text-body-sm-medium text-primary">{request.name}</span>
                      {slaTimers[request.id] && <CustomerRequestSlaBadge timer={slaTimers[request.id]} />}
                    </div>
                    <span className="text-caption-sm-regular text-tertiary">
                      {t("customers.requests.added", { time: calculateTimeAgo(request.created_at) })}
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {action(request, "convert", t("customers.requests.actions.convert"))}
                    {action(request, "link", t("customers.requests.actions.link_items"))}
                    {action(request, "edit", t("customers.requests.actions.edit"))}
                    {action(request, "delete", t("customers.requests.actions.delete"))}
                  </div>
                </div>
                {request.link && isValidUrl(request.link) && (
                  <a
                    href={request.link.includes("://") ? request.link : `https://${request.link}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="truncate text-caption-md-regular text-accent-primary hover:underline"
                  >
                    {request.link}
                  </a>
                )}
                {request.description_stripped && (
                  <p className="text-body-xs-regular whitespace-pre-line text-secondary">
                    {request.description_stripped}
                  </p>
                )}
                <div className="flex flex-col gap-1">
                  <span className="text-caption-sm-medium text-tertiary">{t("customers.requests.linked_items")}</span>
                  {linked.length === 0 ? (
                    <span className="text-caption-md-regular text-tertiary">{t("customers.requests.no_items")}</span>
                  ) : (
                    <ul className="flex flex-wrap gap-2">
                      {linked.map((item) => (
                        <li
                          key={item!.id}
                          className="flex items-center gap-1 rounded-md border border-subtle px-2 py-0.5 text-caption-md-regular"
                        >
                          <Link
                            href={`/${workspaceSlug}/browse/${item!.project__identifier}-${item!.sequence_id}/`}
                            className="text-primary hover:underline"
                          >
                            {item!.project__identifier}-{item!.sequence_id} {item!.name}
                          </Link>
                          <IconButton
                            variant="ghost"
                            size="sm"
                            icon={<Icon icon={CloseOutline} />}
                            aria-label={t("customers.work_items.unlink_aria", {
                              id: `${item!.project__identifier}-${item!.sequence_id}`,
                            })}
                            onClick={() => void handleUnlink(request, item!.id)}
                          />
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {dialog?.kind === "create" && (
        <CustomerRequestFormDialog
          onSubmit={(data) => createRequest(workspaceSlug, customerId, data)}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === "edit" && (
        <CustomerRequestFormDialog
          request={dialog.request}
          onSubmit={(data) => updateRequest(workspaceSlug, customerId, dialog.request.id, data)}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === "convert" && (
        <ConvertRequestDialog
          workspaceSlug={workspaceSlug}
          request={dialog.request}
          onSubmit={(data) => convertRequest(workspaceSlug, customerId, dialog.request.id, data)}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === "link" && (
        <LinkWorkItemsModal
          workspaceSlug={workspaceSlug}
          isOpen
          linkedIds={dialog.request.work_item_ids}
          onClose={() => setDialog(null)}
          onSubmit={async (ids) => {
            try {
              await linkWorkItems(workspaceSlug, customerId, ids, dialog.request.id);
              setToast({ type: "success", title: t("customers.requests.toasts.linked") });
            } catch (error) {
              setToast({
                type: "error",
                title: t("customers.requests.toasts.link_failed"),
                message: customerErrorMessage(t, error),
              });
            }
          }}
        />
      )}
      <ConfirmDialog
        isOpen={!!deleting}
        variant="danger"
        title={t("customers.requests.delete_dialog.title", { name: deleting?.name ?? "" })}
        content={t("customers.requests.delete_dialog.description")}
        isSubmitting={isDeleting}
        primaryButtonText={{
          default: t("customers.requests.delete_dialog.confirm"),
          loading: t("customers.requests.delete_dialog.confirming"),
        }}
        secondaryButtonText={t("common.cancel")}
        handleClose={() => setDialog(null)}
        handleSubmit={() => (deleting ? handleDelete(deleting) : Promise.resolve())}
      />
    </section>
  );
});
