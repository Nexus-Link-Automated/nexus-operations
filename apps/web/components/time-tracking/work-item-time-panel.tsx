/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useCallback, useEffect, useState } from "react";
import { observer } from "mobx-react";
// plane imports
import { Button } from "@makeplane/propel/components/button";
import { Icon } from "@makeplane/propel/components/icon";
import { IconButton } from "@makeplane/propel/components/icon-button";
import { DeleteOutline, EditOutline } from "@makeplane/propel/icons";
import { ConfirmDialog } from "@plane/blocks/dialog";
import { setToast } from "@plane/blocks/toast";
import { useTranslation } from "@plane/i18n";
import type { TWorkLog, TWorkLogPayload } from "@plane/types";
import { EEstimateSystem } from "@plane/types";
import { renderFormattedDate } from "@plane/utils";
// hooks
import { useProjectEstimates } from "@/hooks/store/estimates";
import { useEstimate } from "@/hooks/store/estimates/use-estimate";
import { useIssueDetail } from "@/hooks/store/use-issue-detail";
import { useMember } from "@/hooks/store/use-member";
import { useTimeLog } from "@/hooks/store/use-time-log";
import { useUser } from "@/hooks/store/user";
// local imports
import { formatDuration } from "./duration";
import { canChangeLog, fromISODate, timeLogErrorMessage, useTimeAccess } from "./helpers";
import { WorkLogForm } from "./work-log-form";

type Props = {
  workspaceSlug: string;
  projectId: string;
  issueId: string;
};

/** The work item's time estimate in minutes, when the project estimates in time and the item has one. */
const useTimeEstimate = (projectId: string, estimatePointId: string | null | undefined): number | null => {
  const { currentActiveEstimateIdByProjectId } = useProjectEstimates();
  const estimate = useEstimate(currentActiveEstimateIdByProjectId(projectId));
  if (!estimatePointId || estimate?.type !== EEstimateSystem.TIME) return null;
  const value = Number(estimate.estimatePointById?.(estimatePointId)?.value);
  return Number.isFinite(value) && value > 0 ? value : null;
};

/**
 * Time logged on the work item, in the detail and peek sidebars: the total (against the estimate when the project
 * estimates in time), each log with who logged it, the day and the note. Project members and admins log time; a log
 * is edited or removed by whoever logged it or by an admin, as the API allows. Guests see the list only.
 */
export const WorkItemTimePanel = observer(function WorkItemTimePanel({ workspaceSlug, projectId, issueId }: Props) {
  const { t } = useTranslation();
  const access = useTimeAccess(workspaceSlug, projectId);
  const { getWorkItemLogs, getWorkItemTotal, fetchWorkItemLogs, createLog, updateLog, removeLog } = useTimeLog();
  const { getUserDetails } = useMember();
  const { data: currentUser } = useUser();
  const {
    issue: { getIssueById },
  } = useIssueDetail();
  const [loadFailed, setLoadFailed] = useState(false);
  const [mode, setMode] = useState<{ kind: "create" } | { kind: "edit"; log: TWorkLog } | null>(null);
  const [deleting, setDeleting] = useState<TWorkLog | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const logs = getWorkItemLogs(issueId);
  const total = getWorkItemTotal(issueId);
  const estimate = useTimeEstimate(projectId, getIssueById(issueId)?.estimate_point);

  const load = useCallback(() => {
    setLoadFailed(false);
    fetchWorkItemLogs(workspaceSlug, projectId, issueId).catch(() => setLoadFailed(true));
  }, [fetchWorkItemLogs, workspaceSlug, projectId, issueId]);

  useEffect(() => {
    if (workspaceSlug && projectId && issueId) load();
  }, [load, workspaceSlug, projectId, issueId]);

  const save = async (payload: TWorkLogPayload) => {
    try {
      if (mode?.kind === "edit") {
        await updateLog(workspaceSlug, projectId, issueId, mode.log.id, payload);
        setToast({ type: "success", title: t("time_logs.panel.updated") });
      } else {
        await createLog(workspaceSlug, projectId, issueId, payload);
        setToast({ type: "success", title: t("time_logs.panel.logged") });
      }
      setMode(null);
    } catch (error) {
      setToast({ type: "error", title: t("time_logs.panel.save_failed"), message: timeLogErrorMessage(t, error) });
      throw error;
    }
  };

  const confirmDelete = async () => {
    if (!deleting) return;
    setIsDeleting(true);
    try {
      await removeLog(workspaceSlug, projectId, issueId, deleting.id);
      setToast({ type: "success", title: t("time_logs.panel.deleted") });
      setDeleting(null);
    } catch (error) {
      setToast({ type: "error", title: t("time_logs.panel.delete_failed"), message: timeLogErrorMessage(t, error) });
    } finally {
      setIsDeleting(false);
    }
  };

  const overEstimate = estimate !== null && total > estimate;

  return (
    <section className="flex flex-col gap-3" aria-label={t("time_logs.panel.title")} data-testid="work-item-time">
      <div className="flex items-center justify-between gap-2">
        <h5 className="text-body-sm-semibold text-primary">{t("time_logs.panel.title")}</h5>
        {access.canLog && mode === null && (
          <Button
            variant="ghost"
            size="sm"
            stretch="auto"
            label={t("time_logs.panel.log_time")}
            onClick={() => setMode({ kind: "create" })}
          />
        )}
      </div>

      {logs && (
        <p className="text-caption-md-regular text-secondary" data-testid="work-item-time-total">
          {estimate !== null
            ? t("time_logs.panel.total_of_estimate", {
                logged: formatDuration(total),
                estimate: formatDuration(estimate),
              })
            : t("time_logs.panel.total", { logged: formatDuration(total) })}
          {overEstimate && (
            <span className="ml-1 text-danger-primary">
              {t("time_logs.panel.over_estimate", { over: formatDuration(total - (estimate ?? 0)) })}
            </span>
          )}
        </p>
      )}

      {mode?.kind === "create" && (
        <WorkLogForm idPrefix={`work-log-${issueId}`} onSubmit={save} onCancel={() => setMode(null)} />
      )}

      {loadFailed && (
        <div className="flex items-center gap-2">
          <p className="text-caption-md-regular text-danger-primary">{t("time_logs.panel.load_failed")}</p>
          <Button variant="ghost" size="sm" stretch="auto" label={t("time_logs.retry")} onClick={load} />
        </div>
      )}
      {logs && logs.length === 0 && mode === null && (
        <p className="text-caption-md-regular text-tertiary">{t("time_logs.panel.empty")}</p>
      )}
      {logs && logs.length > 0 && (
        <ul className="flex flex-col gap-1" aria-label={t("time_logs.panel.entries")}>
          {logs.map((log) => {
            if (mode?.kind === "edit" && mode.log.id === log.id)
              return (
                <li key={log.id}>
                  <WorkLogForm
                    log={log}
                    idPrefix={`work-log-${log.id}`}
                    onSubmit={save}
                    onCancel={() => setMode(null)}
                  />
                </li>
              );
            const author = log.logged_by ? getUserDetails(log.logged_by) : undefined;
            const editable = canChangeLog(log, currentUser?.id, access);
            return (
              <li
                key={log.id}
                data-testid="work-log"
                className="group flex items-start justify-between gap-2 rounded-md px-1 py-1 hover:bg-layer-1"
              >
                <div className="flex min-w-0 flex-col">
                  <div className="flex items-baseline gap-2">
                    <span className="text-body-xs-semibold text-primary">{formatDuration(log.duration)}</span>
                    <span className="truncate text-caption-md-regular text-secondary">
                      {author?.display_name ?? t("time_logs.unknown_member")}
                    </span>
                    <span className="shrink-0 text-caption-md-regular text-tertiary">
                      {renderFormattedDate(fromISODate(log.logged_on))}
                    </span>
                  </div>
                  {log.description && (
                    <p className="text-caption-md-regular break-words whitespace-pre-wrap text-tertiary">
                      {log.description}
                    </p>
                  )}
                </div>
                {editable && mode === null && (
                  <div className="flex shrink-0 gap-0.5">
                    <IconButton
                      variant="ghost"
                      size="sm"
                      icon={<Icon icon={EditOutline} />}
                      aria-label={t("time_logs.panel.edit_aria", { duration: formatDuration(log.duration) })}
                      onClick={() => setMode({ kind: "edit", log })}
                    />
                    <IconButton
                      variant="ghost"
                      size="sm"
                      icon={<Icon icon={DeleteOutline} />}
                      aria-label={t("time_logs.panel.delete_aria", { duration: formatDuration(log.duration) })}
                      onClick={() => setDeleting(log)}
                    />
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      <ConfirmDialog
        isOpen={deleting !== null}
        variant="danger"
        title={t("time_logs.delete_dialog.title")}
        content={t("time_logs.delete_dialog.description", {
          duration: deleting ? formatDuration(deleting.duration) : "",
        })}
        isSubmitting={isDeleting}
        primaryButtonText={{
          default: t("time_logs.delete_dialog.confirm"),
          loading: t("time_logs.delete_dialog.confirming"),
        }}
        secondaryButtonText={t("common.cancel")}
        handleClose={() => setDeleting(null)}
        handleSubmit={confirmDelete}
      />
    </section>
  );
});
