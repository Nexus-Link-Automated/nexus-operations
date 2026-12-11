/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useCallback, useEffect, useState } from "react";
import { observer } from "mobx-react";
import { useRouter } from "next/navigation";
// plane imports
import { Button } from "@makeplane/propel/components/button";
import { ConfirmDialog } from "@plane/blocks/dialog";
import { EmptyStateDetailed } from "@plane/blocks/empty-state";
import { setToast } from "@plane/blocks/toast";
import { useTranslation } from "@plane/i18n";
import { PlanningServiceError } from "@plane/services";
// components
import { planningErrorMessage, useWorkspacePlanningAccess } from "@/components/planning/helpers";
import { useMemberName } from "@/components/planning/lead-select";
import { PlanningProgressBar } from "@/components/planning/progress-bar";
import { PlanningRichTextSection } from "@/components/planning/rich-text-section";
import { PlanningWorkItemsTable } from "@/components/planning/work-items-table";
// hooks
import { useInitiative } from "@/hooks/store/use-initiative";
// local imports
import { InitiativeFormDialog } from "./initiative-form-dialog";
import { InitiativeProjects } from "./initiative-projects";
import { dateRange } from "./initiatives-list";
import { InitiativeStateBadge } from "./state-badge";

type Props = {
  workspaceSlug: string;
  initiativeId: string;
};

/**
 * One initiative: state, lead, dates and progress; its description; the projects rolled up under it; its work items.
 * Members and admins edit and link; deleting takes the creator or a workspace admin; guests read.
 */
export const InitiativeDetail = observer(function InitiativeDetail({ workspaceSlug, initiativeId }: Props) {
  const { t } = useTranslation();
  const router = useRouter();
  const { canEdit, canDelete } = useWorkspacePlanningAccess(workspaceSlug);
  const {
    getInitiative,
    fetchInitiative,
    updateInitiative,
    removeInitiative,
    workItemsMap,
    fetchWorkItems,
    addWorkItems,
    removeWorkItems,
  } = useInitiative();
  const memberName = useMemberName();
  const [notFound, setNotFound] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [itemsFailed, setItemsFailed] = useState(false);
  const [dialog, setDialog] = useState<"edit" | "delete" | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const initiative = getInitiative(initiativeId);

  const load = useCallback(() => {
    setLoadFailed(false);
    setItemsFailed(false);
    fetchInitiative(workspaceSlug, initiativeId).catch((error) => {
      if (error instanceof PlanningServiceError && error.status === 404) setNotFound(true);
      else setLoadFailed(true);
    });
    fetchWorkItems(workspaceSlug, initiativeId).catch(() => setItemsFailed(true));
  }, [fetchInitiative, fetchWorkItems, workspaceSlug, initiativeId]);

  useEffect(() => {
    load();
  }, [load]);

  const handleDelete = async () => {
    setIsDeleting(true);
    try {
      await removeInitiative(workspaceSlug, initiativeId);
      setToast({ type: "success", title: t("initiatives.toasts.deleted") });
      router.push(`/${workspaceSlug}/initiatives`);
    } catch (error) {
      setToast({
        type: "error",
        title: t("initiatives.toasts.delete_failed"),
        message: planningErrorMessage(t, error),
      });
      setIsDeleting(false);
    }
  };

  if (notFound) {
    return (
      <EmptyStateDetailed
        assetKey="initiative"
        title={t("initiatives.detail.not_found")}
        actions={[
          {
            label: t("initiatives.detail.back"),
            variant: "secondary",
            onClick: () => router.push(`/${workspaceSlug}/initiatives`),
          },
        ]}
      />
    );
  }
  if (!initiative) {
    return loadFailed ? (
      <div role="alert" className="flex items-center gap-3 text-body-xs-regular text-danger-primary">
        {t("initiatives.load_failed")}
        <Button variant="secondary" size="sm" stretch="auto" label={t("planning.retry")} onClick={load} />
      </div>
    ) : null;
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1.5">
          <h2 className="truncate text-h5-semibold text-primary">{initiative.name}</h2>
          <div className="flex flex-wrap items-center gap-3 text-caption-md-regular text-tertiary">
            <InitiativeStateBadge state={initiative.state} />
            <span>
              {t("planning.fields.lead")}: {memberName(initiative.lead) || t("planning.fields.no_lead")}
            </span>
            <span>{dateRange(initiative.start_date, initiative.end_date)}</span>
          </div>
        </div>
        <div className="flex gap-2">
          {canEdit && (
            <Button
              variant="secondary"
              size="md"
              stretch="auto"
              label={t("planning.edit")}
              onClick={() => setDialog("edit")}
            />
          )}
          {canDelete(initiative.created_by) && (
            <Button
              variant="secondary"
              size="md"
              stretch="auto"
              label={t("planning.delete")}
              onClick={() => setDialog("delete")}
            />
          )}
        </div>
      </div>

      <section className="flex flex-col gap-2" aria-label={t("planning.columns.progress")}>
        <h3 className="text-body-md-semibold text-primary">{t("planning.columns.progress")}</h3>
        <PlanningProgressBar progress={initiative.progress} showBreakdown className="max-w-md" />
      </section>

      <PlanningRichTextSection
        workspaceSlug={workspaceSlug}
        editorId={`initiative-${initiative.id}-description`}
        title={t("planning.fields.description")}
        html={initiative.description_html}
        emptyText={t("planning.no_description")}
        canEdit={canEdit}
        onSave={(html) => updateInitiative(workspaceSlug, initiative.id, { description_html: html })}
      />

      <InitiativeProjects workspaceSlug={workspaceSlug} initiativeId={initiative.id} canEdit={canEdit} />

      <PlanningWorkItemsTable
        workspaceSlug={workspaceSlug}
        workItems={workItemsMap[initiative.id]}
        loadFailed={itemsFailed}
        canEdit={canEdit}
        emptyKey="initiatives.work_items_empty"
        onAdd={(ids) => addWorkItems(workspaceSlug, initiative.id, ids)}
        onRemove={(id) => removeWorkItems(workspaceSlug, initiative.id, [id])}
      />

      {dialog === "edit" && (
        <InitiativeFormDialog workspaceSlug={workspaceSlug} initiative={initiative} onClose={() => setDialog(null)} />
      )}
      <ConfirmDialog
        isOpen={dialog === "delete"}
        variant="danger"
        title={t("initiatives.delete_dialog.title", { name: initiative.name })}
        content={t("initiatives.delete_dialog.description")}
        isSubmitting={isDeleting}
        primaryButtonText={{ default: t("planning.delete"), loading: t("planning.deleting") }}
        secondaryButtonText={t("common.cancel")}
        handleClose={() => setDialog(null)}
        handleSubmit={handleDelete}
      />
    </div>
  );
});
