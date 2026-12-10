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
import { planningErrorMessage, useWorkspacePlanningAccess } from "@/components/planning/helpers";
import { useMemberName } from "@/components/planning/lead-select";
import { PlanningProgressBar } from "@/components/planning/progress-bar";
import { PlanningRichTextSection } from "@/components/planning/rich-text-section";
import { PlanningWorkItemsTable } from "@/components/planning/work-items-table";
// hooks
import { useRelease } from "@/hooks/store/use-release";
// local imports
import { ReleaseChangelog } from "./release-changelog";
import { ReleaseFormDialog } from "./release-form-dialog";
import { ReleaseLabelChips, ReleaseStatusBadges } from "./status-badge";

type Props = {
  workspaceSlug: string;
  releaseId: string;
};

/**
 * One release: status, date, version tag, lead, labels and progress; its description and changelog; its work items.
 * Members and admins edit, link and write the changelog; deleting takes the creator or a workspace admin; guests read.
 */
export const ReleaseDetail = observer(function ReleaseDetail({ workspaceSlug, releaseId }: Props) {
  const { t } = useTranslation();
  const router = useRouter();
  const { canEdit, canDelete } = useWorkspacePlanningAccess(workspaceSlug);
  const {
    getRelease,
    fetchRelease,
    updateRelease,
    removeRelease,
    labelsMap,
    tagsMap,
    fetchLabels,
    fetchTags,
    workItemsMap,
    fetchWorkItems,
    addWorkItems,
    removeWorkItems,
  } = useRelease();
  const memberName = useMemberName();
  const [notFound, setNotFound] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [itemsFailed, setItemsFailed] = useState(false);
  const [dialog, setDialog] = useState<"edit" | "delete" | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const release = getRelease(releaseId);

  const load = useCallback(() => {
    setLoadFailed(false);
    setItemsFailed(false);
    fetchRelease(workspaceSlug, releaseId).catch((error) => {
      if (error instanceof PlanningServiceError && error.status === 404) setNotFound(true);
      else setLoadFailed(true);
    });
    fetchWorkItems(workspaceSlug, releaseId).catch(() => setItemsFailed(true));
    fetchLabels(workspaceSlug).catch(() => undefined);
    fetchTags(workspaceSlug).catch(() => undefined);
  }, [fetchRelease, fetchWorkItems, fetchLabels, fetchTags, workspaceSlug, releaseId]);

  useEffect(() => {
    load();
  }, [load]);

  const handleDelete = async () => {
    setIsDeleting(true);
    try {
      await removeRelease(workspaceSlug, releaseId);
      setToast({ type: "success", title: t("releases.toasts.deleted") });
      router.push(`/${workspaceSlug}/releases`);
    } catch (error) {
      setToast({ type: "error", title: t("releases.toasts.delete_failed"), message: planningErrorMessage(t, error) });
      setIsDeleting(false);
    }
  };

  if (notFound) {
    return (
      <EmptyStateDetailed
        assetKey="changelog"
        title={t("releases.detail.not_found")}
        actions={[
          {
            label: t("releases.detail.back"),
            variant: "secondary",
            onClick: () => router.push(`/${workspaceSlug}/releases`),
          },
        ]}
      />
    );
  }
  if (!release) {
    return loadFailed ? (
      <div role="alert" className="flex items-center gap-3 text-body-xs-regular text-danger-primary">
        {t("releases.load_failed")}
        <Button variant="secondary" size="sm" stretch="auto" label={t("planning.retry")} onClick={load} />
      </div>
    ) : null;
  }

  const tag = release.tag ? tagsMap[workspaceSlug]?.find((candidate) => candidate.id === release.tag) : undefined;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1.5">
          <h2 className="truncate text-h5-semibold text-primary">{release.name}</h2>
          <div className="flex flex-wrap items-center gap-3 text-caption-md-regular text-tertiary">
            <ReleaseStatusBadges release={release} />
            <span>
              {t("releases.fields.release_date")}:{" "}
              {release.release_date ? renderFormattedDate(release.release_date) : t("planning.not_set")}
            </span>
            {tag && (
              <span>
                {t("releases.fields.tag")}: {tag.version}
              </span>
            )}
            <span>
              {t("planning.fields.lead")}: {memberName(release.lead) || t("planning.fields.no_lead")}
            </span>
          </div>
          <ReleaseLabelChips labelIds={release.label_ids} labels={labelsMap[workspaceSlug]} />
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
          {canDelete(release.created_by) && (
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
        <PlanningProgressBar progress={release.progress} showBreakdown className="max-w-md" />
      </section>

      <PlanningRichTextSection
        workspaceSlug={workspaceSlug}
        editorId={`release-${release.id}-description`}
        title={t("planning.fields.description")}
        html={release.description.description_html}
        emptyText={t("planning.no_description")}
        canEdit={canEdit}
        onSave={(html, json) =>
          updateRelease(workspaceSlug, release.id, { description_html: html, description_json: json })
        }
      />

      <ReleaseChangelog workspaceSlug={workspaceSlug} releaseId={release.id} canEdit={canEdit} />

      <PlanningWorkItemsTable
        workspaceSlug={workspaceSlug}
        workItems={workItemsMap[release.id]}
        loadFailed={itemsFailed}
        canEdit={canEdit}
        emptyKey="releases.work_items_empty"
        onAdd={(ids) => addWorkItems(workspaceSlug, release.id, ids)}
        onRemove={(id) => removeWorkItems(workspaceSlug, release.id, [id])}
      />

      {dialog === "edit" && (
        <ReleaseFormDialog workspaceSlug={workspaceSlug} release={release} onClose={() => setDialog(null)} />
      )}
      <ConfirmDialog
        isOpen={dialog === "delete"}
        variant="danger"
        title={t("releases.delete_dialog.title", { name: release.name })}
        content={t("releases.delete_dialog.description")}
        isSubmitting={isDeleting}
        primaryButtonText={{ default: t("planning.delete"), loading: t("planning.deleting") }}
        secondaryButtonText={t("common.cancel")}
        handleClose={() => setDialog(null)}
        handleSubmit={handleDelete}
      />
    </div>
  );
});
