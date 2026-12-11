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
import { EmptyStateDetailed } from "@plane/blocks/empty-state";
import { useTranslation } from "@plane/i18n";
import type { TMilestone } from "@plane/types";
import { renderFormattedDate } from "@plane/utils";
// components
import type { DataTableColumn } from "@/components/common/data-table";
import { DataTable } from "@/components/common/data-table";
import { useProjectPlanningAccess } from "@/components/planning/helpers";
import { PlanningProgressBar } from "@/components/planning/progress-bar";
// hooks
import { useMilestone } from "@/hooks/store/use-milestone";
// local imports
import { MilestoneFormDialog } from "./milestone-form-dialog";

type Props = {
  workspaceSlug: string;
  projectId: string;
};

/** Earliest target date first, undated last, then newest. */
export const sortMilestones = (milestones: TMilestone[]) =>
  // oxlint-disable-next-line unicorn/no-array-sort -- sorts a copy
  [...milestones].sort((a, b) => {
    if (a.target_date && b.target_date && a.target_date !== b.target_date)
      return a.target_date < b.target_date ? -1 : 1;
    if (!!a.target_date !== !!b.target_date) return a.target_date ? -1 : 1;
    return b.created_at.localeCompare(a.created_at);
  });

/** "overdue" when the target date has passed with work left, else nothing. */
export const isOverdue = (milestone: TMilestone, today = new Date().toISOString().slice(0, 10)) =>
  !!milestone.target_date &&
  milestone.target_date < today &&
  milestone.progress.total > milestone.progress.completed + milestone.progress.cancelled;

/**
 * Project → Milestones: every milestone with its target date (flagged when overdue) and progress, soonest first.
 * Project members and admins add milestones; project guests read.
 */
export const MilestonesList = observer(function MilestonesList({ workspaceSlug, projectId }: Props) {
  const { t } = useTranslation();
  const { canEdit } = useProjectPlanningAccess(workspaceSlug, projectId);
  const { fetchMilestones, getProjectMilestones } = useMilestone();
  const [isLoading, setIsLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [isCreating, setIsCreating] = useState(false);

  const load = useCallback(() => {
    setIsLoading(true);
    setLoadFailed(false);
    fetchMilestones(workspaceSlug, projectId)
      .catch(() => setLoadFailed(true))
      .finally(() => setIsLoading(false));
  }, [fetchMilestones, workspaceSlug, projectId]);

  useEffect(() => {
    load();
  }, [load]);

  const all = getProjectMilestones(projectId);
  const milestones = sortMilestones(all ?? []);

  const columns: DataTableColumn<TMilestone>[] = [
    {
      key: "title",
      content: t("project_milestones.fields.title"),
      tdRender: (milestone) => (
        <Link
          href={`/${workspaceSlug}/projects/${projectId}/milestones/${milestone.id}`}
          className="block max-w-80 truncate text-body-xs-medium text-primary hover:underline"
        >
          {milestone.title}
        </Link>
      ),
    },
    {
      key: "target_date",
      content: t("project_milestones.fields.target_date"),
      tdRender: (milestone) => (
        <span className="flex items-center gap-2 text-body-xs-regular text-secondary">
          {milestone.target_date ? renderFormattedDate(milestone.target_date) : "-"}
          {isOverdue(milestone) && (
            <span className="rounded-sm bg-danger-subtle px-1.5 py-0.5 text-caption-sm-medium text-danger-primary">
              {t("project_milestones.overdue")}
            </span>
          )}
        </span>
      ),
    },
    {
      key: "progress",
      content: t("planning.columns.progress"),
      tdRender: (milestone) => <PlanningProgressBar progress={milestone.progress} className="w-48" />,
    },
  ];

  const isEmpty = !isLoading && !loadFailed && all?.length === 0;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-h5-semibold text-primary">{t("project_milestones.title")}</h2>
        {canEdit && !isEmpty && (
          <Button
            variant="primary"
            size="md"
            stretch="auto"
            label={t("project_milestones.add")}
            onClick={() => setIsCreating(true)}
          />
        )}
      </div>

      {loadFailed && (
        <div role="alert" className="flex items-center gap-3 text-body-xs-regular text-danger-primary">
          {t("project_milestones.load_failed")}
          <Button variant="secondary" size="sm" stretch="auto" label={t("planning.retry")} onClick={load} />
        </div>
      )}

      {isEmpty ? (
        <EmptyStateDetailed
          assetKey="milestone"
          title={t("project_milestones.empty.title")}
          description={t("project_milestones.empty.description")}
          actions={
            canEdit
              ? [{ label: t("project_milestones.add"), variant: "primary", onClick: () => setIsCreating(true) }]
              : undefined
          }
        />
      ) : (
        (milestones.length > 0 || (isLoading && !all)) && (
          <DataTable<TMilestone>
            columns={columns}
            data={milestones}
            keyExtractor={(milestone) => milestone.id}
            isLoading={isLoading && !all}
          />
        )
      )}

      {isCreating && (
        <MilestoneFormDialog workspaceSlug={workspaceSlug} projectId={projectId} onClose={() => setIsCreating(false)} />
      )}
    </div>
  );
});
