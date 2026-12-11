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
import { renderFormattedDate } from "@plane/utils";
// components
import { planningErrorMessage, useProjectPlanningAccess } from "@/components/planning/helpers";
import { PlanningProgressBar } from "@/components/planning/progress-bar";
import { PlanningWorkItemsTable } from "@/components/planning/work-items-table";
// hooks
import { useMilestone } from "@/hooks/store/use-milestone";
// local imports
import { MilestoneFormDialog } from "./milestone-form-dialog";
import { isOverdue } from "./milestones-list";

type Props = {
  workspaceSlug: string;
  projectId: string;
  milestoneId: string;
};

/**
 * One milestone: target date and progress, and its work items (adding one moves it from any other milestone).
 * Project members and admins edit and link; deleting takes the creator or a project admin; project guests read.
 */
export const MilestoneDetail = observer(function MilestoneDetail(props: Props) {
  const { workspaceSlug, projectId, milestoneId } = props;
  const { t } = useTranslation();
  const router = useRouter();
  const { canEdit, canDelete } = useProjectPlanningAccess(workspaceSlug, projectId);
  const { getMilestone, fetchMilestone, removeMilestone, workItemsMap, fetchWorkItems, addWorkItems, removeWorkItems } =
    useMilestone();
  const [notFound, setNotFound] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [itemsFailed, setItemsFailed] = useState(false);
  const [dialog, setDialog] = useState<"edit" | "delete" | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const milestone = getMilestone(milestoneId);
  const listHref = `/${workspaceSlug}/projects/${projectId}/milestones`;

  const load = useCallback(() => {
    setLoadFailed(false);
    setItemsFailed(false);
    fetchMilestone(workspaceSlug, projectId, milestoneId).catch((error) => {
      if (error instanceof PlanningServiceError && error.status === 404) setNotFound(true);
      else setLoadFailed(true);
    });
    fetchWorkItems(workspaceSlug, projectId, milestoneId).catch(() => setItemsFailed(true));
  }, [fetchMilestone, fetchWorkItems, workspaceSlug, projectId, milestoneId]);

  useEffect(() => {
    load();
  }, [load]);

  const handleDelete = async () => {
    setIsDeleting(true);
    try {
      await removeMilestone(workspaceSlug, projectId, milestoneId);
      setToast({ type: "success", title: t("project_milestones.toasts.deleted") });
      router.push(listHref);
    } catch (error) {
      setToast({
        type: "error",
        title: t("project_milestones.toasts.delete_failed"),
        message: planningErrorMessage(t, error),
      });
      setIsDeleting(false);
    }
  };

  if (notFound) {
    return (
      <EmptyStateDetailed
        assetKey="milestone"
        title={t("project_milestones.detail.not_found")}
        actions={[
          { label: t("project_milestones.detail.back"), variant: "secondary", onClick: () => router.push(listHref) },
        ]}
      />
    );
  }
  if (!milestone) {
    return loadFailed ? (
      <div role="alert" className="flex items-center gap-3 text-body-xs-regular text-danger-primary">
        {t("project_milestones.load_failed")}
        <Button variant="secondary" size="sm" stretch="auto" label={t("planning.retry")} onClick={load} />
      </div>
    ) : null;
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1.5">
          <h2 className="truncate text-h5-semibold text-primary">{milestone.title}</h2>
          <span className="flex items-center gap-2 text-caption-md-regular text-tertiary">
            {t("project_milestones.fields.target_date")}:{" "}
            {milestone.target_date ? renderFormattedDate(milestone.target_date) : t("planning.not_set")}
            {isOverdue(milestone) && (
              <span className="rounded-sm bg-danger-subtle px-1.5 py-0.5 text-caption-sm-medium text-danger-primary">
                {t("project_milestones.overdue")}
              </span>
            )}
          </span>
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
          {canDelete(milestone.created_by) && (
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
        <PlanningProgressBar progress={milestone.progress} showBreakdown className="max-w-md" />
      </section>

      <PlanningWorkItemsTable
        workspaceSlug={workspaceSlug}
        projectId={projectId}
        workItems={workItemsMap[milestone.id]}
        loadFailed={itemsFailed}
        canEdit={canEdit}
        emptyKey="project_milestones.work_items_empty"
        onAdd={(ids) => addWorkItems(workspaceSlug, projectId, milestone.id, ids)}
        onRemove={(id) => removeWorkItems(workspaceSlug, projectId, milestone.id, [id])}
      />

      {dialog === "edit" && (
        <MilestoneFormDialog
          workspaceSlug={workspaceSlug}
          projectId={projectId}
          milestone={milestone}
          onClose={() => setDialog(null)}
        />
      )}
      <ConfirmDialog
        isOpen={dialog === "delete"}
        variant="danger"
        title={t("project_milestones.delete_dialog.title", { name: milestone.title })}
        content={t("project_milestones.delete_dialog.description")}
        isSubmitting={isDeleting}
        primaryButtonText={{ default: t("planning.delete"), loading: t("planning.deleting") }}
        secondaryButtonText={t("common.cancel")}
        handleClose={() => setDialog(null)}
        handleSubmit={handleDelete}
      />
    </div>
  );
});
