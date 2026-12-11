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
import { useTranslation } from "@plane/i18n";
import type { TWorkLogRange } from "@plane/types";
import { renderFormattedDate } from "@plane/utils";
// hooks
import { useTimeLog } from "@/hooks/store/use-time-log";
// local imports
import { formatDuration } from "./duration";
import { fromISODate, groupByDay, presetRange } from "./helpers";
import { RangePicker } from "./range-picker";

type Props = {
  workspaceSlug: string;
};

/**
 * The user's own time across the workspace for a range of days (this week by default): the total, then each day with
 * its total and the work items the time went to, newest day first. Only work items the user can still see count.
 */
export const MyTime = observer(function MyTime({ workspaceSlug }: Props) {
  const { t } = useTranslation();
  const { myLogsMap, fetchMyLogs } = useTimeLog();
  const [range, setRange] = useState<Required<TWorkLogRange>>(() => presetRange("this_week"));
  const [status, setStatus] = useState<"loading" | "loaded" | "failed">("loading");
  const mine = myLogsMap[workspaceSlug];
  const current = mine && mine.date_from === range.date_from && mine.date_to === range.date_to ? mine : undefined;

  const load = useCallback(() => {
    setStatus("loading");
    fetchMyLogs(workspaceSlug, range)
      .then((result) => {
        if (result) setStatus("loaded");
        return result;
      })
      .catch(() => setStatus("failed"));
  }, [fetchMyLogs, workspaceSlug, range]);

  useEffect(() => {
    load();
  }, [load]);

  const days = current ? groupByDay(current.results) : [];

  return (
    <div className="flex flex-col gap-5" data-testid="my-time">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <RangePicker idPrefix="my-time" value={range} onChange={setRange} />
        {current && (
          <div className="text-right">
            <p className="text-caption-md-regular text-tertiary">
              {t("time_logs.my_time.range_total", {
                from: renderFormattedDate(fromISODate(current.date_from)),
                to: renderFormattedDate(fromISODate(current.date_to)),
              })}
            </p>
            <p className="text-h4-semibold text-primary" data-testid="my-time-total">
              {formatDuration(current.total_duration)}
            </p>
          </div>
        )}
      </div>

      {status === "failed" && (
        <div className="flex items-center gap-2">
          <p className="text-body-sm-regular text-danger-primary">{t("time_logs.my_time.load_failed")}</p>
          <Button variant="secondary" size="sm" stretch="auto" label={t("time_logs.retry")} onClick={load} />
        </div>
      )}
      {status !== "failed" && !current && <p className="text-body-sm-regular text-tertiary">{t("common.loading")}</p>}
      {current?.truncated && (
        <p className="text-caption-md-regular text-warning-primary">
          {t("time_logs.my_time.truncated", { shown: current.results.length, total: current.entry_count })}
        </p>
      )}
      {current && days.length === 0 && (
        <p className="text-body-sm-regular text-tertiary">{t("time_logs.my_time.empty")}</p>
      )}

      {days.map((group) => (
        <section key={group.day} className="flex flex-col gap-1" aria-label={group.day} data-testid="my-time-day">
          <div className="flex items-center justify-between border-b border-subtle pb-1">
            <h3 className="text-body-sm-semibold text-primary">
              {renderFormattedDate(fromISODate(group.day), "EEEE, MMM d, yyyy")}
            </h3>
            <span className="text-body-sm-semibold text-secondary">{formatDuration(group.total)}</span>
          </div>
          <ul className="flex flex-col">
            {group.entries.map((entry) => (
              <li
                key={entry.id}
                className="flex items-start justify-between gap-4 rounded-md px-1 py-1.5 hover:bg-layer-1"
              >
                <div className="flex min-w-0 flex-col">
                  <Link
                    href={`/${workspaceSlug}/browse/${entry.work_item.project_identifier}-${entry.work_item.sequence_id}/`}
                    className="truncate text-body-sm-medium text-primary hover:underline"
                  >
                    <span className="mr-2 text-tertiary">
                      {entry.work_item.project_identifier}-{entry.work_item.sequence_id}
                    </span>
                    {entry.work_item.name}
                  </Link>
                  {entry.description && (
                    <p className="text-caption-md-regular break-words whitespace-pre-wrap text-tertiary">
                      {entry.description}
                    </p>
                  )}
                </div>
                <span className="shrink-0 text-body-sm-medium text-secondary">{formatDuration(entry.duration)}</span>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
});
