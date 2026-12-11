/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useState } from "react";
import { observer } from "mobx-react";
import Link from "next/link";
// plane imports
import { Button } from "@makeplane/propel/components/button";
import { ConfirmDialog } from "@plane/blocks/dialog";
import { setToast } from "@plane/blocks/toast";
import { useTranslation } from "@plane/i18n";
import type { TPlanningWorkItem } from "@plane/types";
import { generateWorkItemLink } from "@plane/utils";
// components
import type { DataTableColumn } from "@/components/common/data-table";
import { DataTable } from "@/components/common/data-table";
// local imports
import { planningErrorMessage, workItemKey } from "./helpers";
import { PlanningLinkWorkItemsModal } from "./link-work-items-modal";

type Props = {
  workspaceSlug: string;
  /** Limits the picker to one project (milestones). */
  projectId?: string;
  /** The linked work items, or undefined while they load. */
  workItems: TPlanningWorkItem[] | undefined;
  loadFailed: boolean;
  canEdit: boolean;
  onAdd: (workItemIds: string[]) => Promise<void>;
  onRemove: (workItemId: string) => Promise<void>;
  /** i18n key of the empty text. */
  emptyKey: string;
};

/**
 * The work items in a release, milestone or initiative: key, name, state and priority, each opening the work item.
 * Members and admins add existing work items and remove them (with a confirmation).
 */
export const PlanningWorkItemsTable = observer(function PlanningWorkItemsTable(props: Props) {
  const { workspaceSlug, projectId, workItems, loadFailed, canEdit, onAdd, onRemove, emptyKey } = props;
  const { t } = useTranslation();
  const [isAdding, setIsAdding] = useState(false);
  const [removing, setRemoving] = useState<TPlanningWorkItem | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleRemove = async (item: TPlanningWorkItem) => {
    setIsSubmitting(true);
    try {
      await onRemove(item.id);
      setToast({ type: "success", title: t("planning.work_items.toasts.removed") });
      setRemoving(null);
    } catch (error) {
      setToast({
        type: "error",
        title: t("planning.work_items.toasts.remove_failed"),
        message: planningErrorMessage(t, error),
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  const columns: DataTableColumn<TPlanningWorkItem>[] = [
    {
      key: "name",
      content: t("planning.work_items.columns.name"),
      tdRender: (item) => (
        <Link
          href={generateWorkItemLink({
            workspaceSlug,
            projectId: item.project_id,
            issueId: item.id,
            projectIdentifier: item.project_identifier,
            sequenceId: item.sequence_id,
          })}
          className="flex max-w-96 min-w-0 items-center gap-2 text-body-xs-medium text-primary hover:underline"
        >
          <span className="shrink-0 text-tertiary">{workItemKey(item)}</span>
          <span className="truncate">{item.name}</span>
        </Link>
      ),
    },
    {
      key: "state",
      content: t("planning.work_items.columns.state"),
      tdRender: (item) => (
        <span className="flex items-center gap-1.5 text-body-xs-regular">
          {item.state_color && (
            <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: item.state_color }} />
          )}
          {item.state_name ?? "-"}
        </span>
      ),
    },
    {
      key: "priority",
      content: t("planning.work_items.columns.priority"),
      tdRender: (item) => <span className="text-body-xs-regular capitalize">{item.priority}</span>,
    },
  ];
  if (canEdit) {
    columns.push({
      key: "actions",
      content: "",
      tdRender: (item) => (
        <div className="flex justify-end px-2">
          <Button
            variant="secondary"
            size="sm"
            stretch="auto"
            label={t("planning.work_items.remove")}
            aria-label={t("planning.work_items.remove_aria", { id: workItemKey(item) })}
            onClick={() => setRemoving(item)}
          />
        </div>
      ),
    });
  }

  return (
    <section className="flex flex-col gap-3" aria-label={t("planning.work_items.title")}>
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-body-md-semibold text-primary">
          {t("planning.work_items.title")}
          {workItems ? ` (${workItems.length})` : ""}
        </h3>
        {canEdit && (
          <Button
            variant="secondary"
            size="md"
            stretch="auto"
            label={t("planning.work_items.add")}
            onClick={() => setIsAdding(true)}
          />
        )}
      </div>
      {loadFailed && (
        <p role="alert" className="text-body-xs-regular text-danger-primary">
          {t("planning.work_items.load_failed")}
        </p>
      )}
      {workItems && workItems.length === 0 && (
        <p className="rounded-lg border border-subtle bg-surface-1 px-4 py-8 text-center text-body-sm-regular text-tertiary">
          {t(emptyKey)}
        </p>
      )}
      {workItems && workItems.length > 0 && (
        <DataTable<TPlanningWorkItem> columns={columns} data={workItems} keyExtractor={(item) => item.id} />
      )}
      {canEdit && (
        <PlanningLinkWorkItemsModal
          workspaceSlug={workspaceSlug}
          projectId={projectId}
          isOpen={isAdding}
          linkedIds={(workItems ?? []).map((item) => item.id)}
          onClose={() => setIsAdding(false)}
          onSubmit={async (ids) => {
            try {
              await onAdd(ids);
              setToast({ type: "success", title: t("planning.work_items.toasts.added", { count: ids.length }) });
            } catch (error) {
              setToast({
                type: "error",
                title: t("planning.work_items.toasts.add_failed"),
                message: planningErrorMessage(t, error),
              });
            }
          }}
        />
      )}
      <ConfirmDialog
        isOpen={!!removing}
        variant="danger"
        title={t("planning.work_items.remove_dialog.title", { id: removing ? workItemKey(removing) : "" })}
        content={t("planning.work_items.remove_dialog.description")}
        isSubmitting={isSubmitting}
        primaryButtonText={{
          default: t("planning.work_items.remove"),
          loading: t("planning.work_items.removing"),
        }}
        secondaryButtonText={t("common.cancel")}
        handleClose={() => setRemoving(null)}
        handleSubmit={() => (removing ? handleRemove(removing) : Promise.resolve())}
      />
    </section>
  );
});
