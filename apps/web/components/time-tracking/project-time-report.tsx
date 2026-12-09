/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { observer } from "mobx-react";
import Link from "next/link";
// plane imports
import { Button } from "@makeplane/propel/components/button";
import { Icon } from "@makeplane/propel/components/icon";
import { SelectField } from "@makeplane/propel/components/select-field";
import { DownloadOutline } from "@makeplane/propel/icons";
import { setToast } from "@plane/blocks/toast";
import { useTranslation } from "@plane/i18n";
import type { TWorkLogRange } from "@plane/types";
// hooks
import { useMember } from "@/hooks/store/use-member";
import { useProject } from "@/hooks/store/use-project";
import { useTimeLog } from "@/hooks/store/use-time-log";
// local imports
import { formatDuration } from "./duration";
import { downloadCsv, presetRange, reportCsv, reportCsvName, timeLogErrorMessage } from "./helpers";
import { RangePicker } from "./range-picker";

type Props = {
  workspaceSlug: string;
  initialProjectId?: string;
};

/**
 * A project's time over a range of days: the total, then per member and per work item (with each item's members), and
 * a CSV of every entry. Any project member may read it; a guest who sees only their own work items gets only the time
 * logged on those, as the API decides.
 */
export const ProjectTimeReport = observer(function ProjectTimeReport({ workspaceSlug, initialProjectId }: Props) {
  const { t } = useTranslation();
  const { joinedProjectIds, getPartialProjectById } = useProject();
  const { getUserDetails } = useMember();
  const { reportMap, fetchReport, fetchReportEntries } = useTimeLog();
  const projects = useMemo(
    () =>
      joinedProjectIds
        .map((projectId) => getPartialProjectById(projectId))
        .filter((project) => !!project && !project.archived_at),
    [joinedProjectIds, getPartialProjectById]
  );
  const [projectId, setProjectId] = useState<string | null>(
    initialProjectId && joinedProjectIds.includes(initialProjectId) ? initialProjectId : null
  );
  const [range, setRange] = useState<Required<TWorkLogRange>>(() => presetRange("this_week"));
  const [status, setStatus] = useState<"idle" | "loading" | "loaded" | "failed">("idle");
  const [isExporting, setIsExporting] = useState(false);
  const selectedId = projectId ?? projects[0]?.id ?? null;
  const project = selectedId ? getPartialProjectById(selectedId) : undefined;
  const stored = selectedId ? reportMap[selectedId] : undefined;
  const report =
    stored && stored.date_from === range.date_from && stored.date_to === range.date_to ? stored : undefined;

  const memberName = useCallback(
    (memberId: string | null) =>
      (memberId ? getUserDetails(memberId)?.display_name : undefined) ?? t("time_logs.unknown_member"),
    [getUserDetails, t]
  );

  const load = useCallback(() => {
    if (!selectedId) return;
    setStatus("loading");
    fetchReport(workspaceSlug, selectedId, range)
      .then((result) => {
        if (result) setStatus("loaded");
        return result;
      })
      .catch(() => setStatus("failed"));
  }, [fetchReport, workspaceSlug, selectedId, range]);

  useEffect(() => {
    load();
  }, [load]);

  const exportCsv = async () => {
    if (!selectedId || !project) return;
    setIsExporting(true);
    try {
      const { entries, truncated, report: full } = await fetchReportEntries(workspaceSlug, selectedId, range);
      downloadCsv(reportCsvName(project.identifier ?? "project", full), reportCsv(entries, memberName));
      if (truncated)
        setToast({
          type: "warning",
          title: t("time_logs.report.export_truncated", { shown: entries.length, total: full.entry_count }),
        });
    } catch (error) {
      setToast({ type: "error", title: t("time_logs.report.export_failed"), message: timeLogErrorMessage(t, error) });
    } finally {
      setIsExporting(false);
    }
  };

  if (projects.length === 0)
    return <p className="text-body-sm-regular text-tertiary">{t("time_logs.report.no_projects")}</p>;

  const share = (minutes: number) =>
    report && report.total_duration > 0 ? `${Math.round((minutes / report.total_duration) * 100)}%` : "";

  return (
    <div className="flex flex-col gap-5" data-testid="project-time-report">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-wrap items-end gap-3">
          <div className="w-56">
            <SelectField<string>
              label={t("time_logs.report.project")}
              size="md"
              width="auto"
              options={projects.map((item) => ({ value: item!.id, label: item!.name }))}
              value={selectedId ?? ""}
              onValueChange={(value) => value && setProjectId(value)}
            />
          </div>
          <RangePicker idPrefix="project-time" value={range} onChange={setRange} />
        </div>
        <Button
          variant="secondary"
          size="md"
          stretch="auto"
          icon={<Icon icon={DownloadOutline} />}
          label={t("time_logs.report.export")}
          loading={isExporting}
          disabled={!report || report.entry_count === 0}
          onClick={() => void exportCsv()}
        />
      </div>

      {status === "failed" && (
        <div className="flex items-center gap-2">
          <p className="text-body-sm-regular text-danger-primary">{t("time_logs.report.load_failed")}</p>
          <Button variant="secondary" size="sm" stretch="auto" label={t("time_logs.retry")} onClick={load} />
        </div>
      )}
      {status !== "failed" && !report && <p className="text-body-sm-regular text-tertiary">{t("common.loading")}</p>}

      {report && (
        <>
          <p className="text-body-sm-regular text-secondary" data-testid="project-time-total">
            {t("time_logs.report.total", {
              logged: formatDuration(report.total_duration),
              count: report.entry_count,
            })}
          </p>
          {report.entry_count === 0 ? (
            <p className="text-body-sm-regular text-tertiary">{t("time_logs.report.empty")}</p>
          ) : (
            <div className="grid gap-6 lg:grid-cols-2">
              <section aria-label={t("time_logs.report.by_member")}>
                <h3 className="mb-2 text-body-sm-semibold text-primary">{t("time_logs.report.by_member")}</h3>
                <table className="w-full text-body-xs-regular">
                  <thead>
                    <tr className="border-b border-subtle text-left text-tertiary">
                      <th className="py-1 font-medium">{t("time_logs.report.member")}</th>
                      <th className="py-1 text-right font-medium">{t("time_logs.report.entries")}</th>
                      <th className="py-1 text-right font-medium">{t("time_logs.report.time")}</th>
                      <th className="py-1 text-right font-medium">{t("time_logs.report.share")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.by_member.map((row) => (
                      <tr
                        key={row.member_id ?? "unknown"}
                        className="border-b border-subtle"
                        data-testid="report-member"
                      >
                        <td className="py-1.5 text-primary">{memberName(row.member_id)}</td>
                        <td className="py-1.5 text-right text-secondary">{row.entry_count}</td>
                        <td className="py-1.5 text-right text-primary">{formatDuration(row.duration)}</td>
                        <td className="py-1.5 text-right text-tertiary">{share(row.duration)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </section>
              <section aria-label={t("time_logs.report.by_work_item")}>
                <h3 className="mb-2 text-body-sm-semibold text-primary">{t("time_logs.report.by_work_item")}</h3>
                <table className="w-full text-body-xs-regular">
                  <thead>
                    <tr className="border-b border-subtle text-left text-tertiary">
                      <th className="py-1 font-medium">{t("time_logs.report.work_item")}</th>
                      <th className="py-1 font-medium">{t("time_logs.report.members")}</th>
                      <th className="py-1 text-right font-medium">{t("time_logs.report.time")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.by_work_item.map((row) => (
                      <tr key={row.work_item.id} className="border-b border-subtle" data-testid="report-work-item">
                        <td className="max-w-64 truncate py-1.5">
                          <Link
                            href={`/${workspaceSlug}/browse/${row.work_item.project_identifier}-${row.work_item.sequence_id}/`}
                            className="text-primary hover:underline"
                          >
                            <span className="mr-1.5 text-tertiary">
                              {row.work_item.project_identifier}-{row.work_item.sequence_id}
                            </span>
                            {row.work_item.name}
                          </Link>
                        </td>
                        <td className="py-1.5 text-secondary">
                          {row.members
                            .map((member) => `${memberName(member.member_id)} ${formatDuration(member.duration)}`)
                            .join(", ")}
                        </td>
                        <td className="py-1.5 text-right text-primary">{formatDuration(row.duration)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </section>
            </div>
          )}
        </>
      )}
    </div>
  );
});
