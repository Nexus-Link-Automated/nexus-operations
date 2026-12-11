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
import { ConfirmDialog } from "@plane/blocks/dialog";
import { setToast } from "@plane/blocks/toast";
import { useTranslation } from "@plane/i18n";
import type { TCustomerWorkItem } from "@plane/types";
import { generateWorkItemLink } from "@plane/utils";
// components
import type { DataTableColumn } from "@/components/common/data-table";
import { DataTable } from "@/components/common/data-table";
// hooks
import { useCustomer } from "@/hooks/store/use-customer";
// local imports
import { customerErrorMessage } from "./helpers";
import { LinkWorkItemsModal } from "./link-work-items-modal";

type Props = {
  workspaceSlug: string;
  customerId: string;
};

const identifier = (item: TCustomerWorkItem) => `${item.project__identifier}-${item.sequence_id}`;

/**
 * Every work item linked to the customer, directly or through a request, that the user may view: identifier, name,
 * state and priority. Members and admins link existing work items and unlink them (which removes every link to that
 * work item, including the ones made through requests).
 */
export const CustomerWorkItems = observer(function CustomerWorkItems({ workspaceSlug, customerId }: Props) {
  const { t } = useTranslation();
  const { workItemsMap, fetchWorkItems, linkWorkItems, unlinkWorkItem } = useCustomer();
  const [loadFailed, setLoadFailed] = useState(false);
  const [isLinking, setIsLinking] = useState(false);
  const [unlinking, setUnlinking] = useState<TCustomerWorkItem | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const workItems = workItemsMap[customerId];

  const load = useCallback(() => {
    setLoadFailed(false);
    fetchWorkItems(workspaceSlug, customerId).catch(() => setLoadFailed(true));
  }, [fetchWorkItems, workspaceSlug, customerId]);

  useEffect(() => {
    load();
  }, [load]);

  const handleUnlink = async (item: TCustomerWorkItem) => {
    setIsSubmitting(true);
    try {
      await unlinkWorkItem(workspaceSlug, customerId, item.id);
      setToast({ type: "success", title: t("customers.work_items.toasts.unlinked") });
      setUnlinking(null);
    } catch (error) {
      setToast({
        type: "error",
        title: t("customers.work_items.toasts.unlink_failed"),
        message: customerErrorMessage(t, error),
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  const columns: DataTableColumn<TCustomerWorkItem>[] = [
    {
      key: "name",
      content: t("customers.work_items.columns.name"),
      tdRender: (item) => (
        <Link
          href={generateWorkItemLink({
            workspaceSlug,
            projectId: item.project_id,
            issueId: item.id,
            projectIdentifier: item.project__identifier,
            sequenceId: item.sequence_id,
          })}
          className="flex max-w-96 min-w-0 items-center gap-2 text-body-xs-medium text-primary hover:underline"
        >
          <span className="shrink-0 text-tertiary">{identifier(item)}</span>
          <span className="truncate">{item.name}</span>
        </Link>
      ),
    },
    {
      key: "state",
      content: t("customers.work_items.columns.state"),
      tdRender: (item) => (
        <span className="flex items-center gap-1.5 text-body-xs-regular">
          {item.state__color && (
            <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: item.state__color }} />
          )}
          {item.state__name ?? "-"}
        </span>
      ),
    },
    {
      key: "priority",
      content: t("customers.work_items.columns.priority"),
      tdRender: (item) => <span className="text-body-xs-regular capitalize">{item.priority}</span>,
    },
    {
      key: "actions",
      content: "",
      tdRender: (item) => (
        <div className="flex justify-end px-2">
          <Button
            variant="secondary"
            size="sm"
            stretch="auto"
            label={t("customers.work_items.unlink")}
            aria-label={t("customers.work_items.unlink_aria", { id: identifier(item) })}
            onClick={() => setUnlinking(item)}
          />
        </div>
      ),
    },
  ];

  return (
    <section className="flex flex-col gap-4" aria-label={t("customers.detail.tabs.work_items")}>
      <div className="flex justify-end">
        <Button
          variant="primary"
          size="md"
          stretch="auto"
          label={t("customers.work_items.link")}
          onClick={() => setIsLinking(true)}
        />
      </div>
      {loadFailed && (
        <p role="alert" className="text-body-xs-regular text-danger-primary">
          {t("customers.work_items.load_failed")}
        </p>
      )}
      {workItems && workItems.length === 0 && (
        <p className="rounded-lg border border-subtle bg-surface-1 px-4 py-10 text-center text-body-sm-regular text-tertiary">
          {t("customers.work_items.empty")}
        </p>
      )}
      {workItems && workItems.length > 0 && (
        <DataTable<TCustomerWorkItem> columns={columns} data={workItems} keyExtractor={(item) => item.id} />
      )}
      <LinkWorkItemsModal
        workspaceSlug={workspaceSlug}
        isOpen={isLinking}
        linkedIds={(workItems ?? []).map((item) => item.id)}
        onClose={() => setIsLinking(false)}
        onSubmit={async (ids) => {
          try {
            await linkWorkItems(workspaceSlug, customerId, ids);
            setToast({ type: "success", title: t("customers.work_items.toasts.linked") });
          } catch (error) {
            setToast({
              type: "error",
              title: t("customers.work_items.toasts.link_failed"),
              message: customerErrorMessage(t, error),
            });
          }
        }}
      />
      <ConfirmDialog
        isOpen={!!unlinking}
        variant="danger"
        title={t("customers.work_items.unlink_dialog.title", { id: unlinking ? identifier(unlinking) : "" })}
        content={t("customers.work_items.unlink_dialog.description")}
        isSubmitting={isSubmitting}
        primaryButtonText={{
          default: t("customers.work_items.unlink"),
          loading: t("customers.work_items.unlinking"),
        }}
        secondaryButtonText={t("common.cancel")}
        handleClose={() => setUnlinking(null)}
        handleSubmit={() => (unlinking ? handleUnlink(unlinking) : Promise.resolve())}
      />
    </section>
  );
});
