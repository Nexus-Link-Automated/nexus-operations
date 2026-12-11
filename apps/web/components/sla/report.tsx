/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useCallback, useEffect, useState } from "react";
// plane imports
import { Badge } from "@makeplane/propel/components/badge";
import { Button } from "@makeplane/propel/components/button";
import { InputField } from "@makeplane/propel/components/input-field";
import { SelectField } from "@makeplane/propel/components/select-field";
import { useTranslation } from "@plane/i18n";
import type { TSlaReport, TSlaReportCounts, TSlaTimer, TSlaTimerFilter } from "@plane/types";
// local imports
import { STATUS_VARIANT, formatRate, isoDate, slaErrorMessage } from "./helpers";
import { slaService } from "./service";
import { SlaTimerSummary } from "./sla-badge";

type Props = { workspaceSlug: string };

const FILTERS: TSlaTimerFilter[] = ["open", "breached", "warning", "paused", "running", "met", "closed"];
const OPEN_STATUSES = ["running", "warning", "paused", "breached"] as const;

function RateTable({
  title,
  rows,
  labelOf,
  testId,
}: {
  title: string;
  rows: (TSlaReportCounts & Record<string, unknown>)[];
  labelOf: (row: TSlaReportCounts & Record<string, unknown>) => string;
  testId: string;
}) {
  const { t } = useTranslation();
  return (
    <section className="flex flex-col gap-2" data-testid={testId}>
      <h4 className="text-body-sm-medium text-primary">{title}</h4>
      {rows.length === 0 ? (
        <p className="text-body-xs-regular text-tertiary">{t("sla.report.no_rows")}</p>
      ) : (
        <table className="w-full text-body-xs-regular">
          <thead>
            <tr className="text-left text-tertiary">
              <th className="py-1 pr-3 font-medium">{title}</th>
              <th className="py-1 pr-3 font-medium">{t("sla.report.total")}</th>
              <th className="py-1 pr-3 font-medium">{t("sla.status.met")}</th>
              <th className="py-1 pr-3 font-medium">{t("sla.status.breached")}</th>
              <th className="py-1 pr-3 font-medium">{t("sla.report.open")}</th>
              <th className="py-1 font-medium">{t("sla.report.breach_rate")}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row, index) => (
              // oxlint-disable-next-line react/no-array-index-key -- report rows have no id of their own and are replaced whole
              <tr key={index} className="border-t border-subtle text-secondary">
                <td className="py-1 pr-3 text-primary">{labelOf(row)}</td>
                <td className="py-1 pr-3">{row.total}</td>
                <td className="py-1 pr-3">{row.met}</td>
                <td className="py-1 pr-3">{row.breached}</td>
                <td className="py-1 pr-3">{row.open}</td>
                <td className="py-1">{formatRate(row.breach_rate)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

/**
 * The SLA report (workspace admins): open timers by status now; for timers started in the chosen period, met,
 * breached and the breach rate by policy, by customer and by month; the timers themselves with a status filter; and
 * the period's timers as CSV.
 */
export function SlaReport({ workspaceSlug }: Props) {
  const { t } = useTranslation();
  const today = new Date();
  const [from, setFrom] = useState(() =>
    isoDate(new Date(today.getFullYear(), today.getMonth(), today.getDate() - 90))
  );
  const [to, setTo] = useState(() => isoDate(today));
  const [status, setStatus] = useState<TSlaTimerFilter>("open");
  const [report, setReport] = useState<TSlaReport | null>(null);
  const [timers, setTimers] = useState<TSlaTimer[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  // What failed, worded at render (the translation function need not be stable).
  const [failure, setFailure] = useState<unknown>(null);

  const load = useCallback(() => {
    setFailure(null);
    slaService
      .getReport(workspaceSlug, { from, to })
      .then(setReport)
      .catch((caught: unknown) => setFailure(caught ?? new Error("failed")));
  }, [workspaceSlug, from, to]);

  const loadTimers = useCallback(
    (next: string | null = null) => {
      slaService
        .listTimers(workspaceSlug, { status, cursor: next })
        .then((page) => {
          setTimers((current) => (next ? [...(current ?? []), ...page.results] : page.results));
          setCursor(page.nextCursor);
          return page;
        })
        .catch((caught: unknown) => setFailure(caught ?? new Error("failed")));
    },
    [workspaceSlug, status]
  );

  useEffect(() => load(), [load]);
  useEffect(() => loadTimers(), [loadTimers]);

  return (
    <section className="flex w-full flex-col gap-6" aria-labelledby="sla-report-heading">
      <div className="flex flex-col gap-1">
        <h3 id="sla-report-heading" className="text-h6-medium text-primary">
          {t("sla.report.title")}
        </h3>
        <p className="text-body-xs-regular text-tertiary">{t("sla.report.description")}</p>
      </div>

      <div className="flex flex-wrap items-end gap-3">
        <InputField
          id="sla-report-from"
          name="from"
          type="date"
          size="lg"
          orientation="vertical"
          label={t("sla.report.from")}
          value={from}
          onChange={(event) => setFrom(event.target.value)}
        />
        <InputField
          id="sla-report-to"
          name="to"
          type="date"
          size="lg"
          orientation="vertical"
          label={t("sla.report.to")}
          value={to}
          onChange={(event) => setTo(event.target.value)}
        />
        <a
          href={slaService.exportUrl(workspaceSlug, { from, to })}
          download
          data-testid="sla-export"
          className="text-body-xs-medium text-accent-primary underline"
        >
          {t("sla.report.export")}
        </a>
      </div>

      {failure !== null && (
        <p role="alert" className="text-body-xs-regular text-danger-primary">
          {slaErrorMessage(t, failure)}
        </p>
      )}

      {report && (
        <>
          <section className="flex flex-col gap-2" data-testid="sla-open-by-status">
            <h4 className="text-body-sm-medium text-primary">{t("sla.report.open_now")}</h4>
            <div className="flex flex-wrap gap-3">
              {OPEN_STATUSES.map((key) => (
                <div key={key} className="flex flex-col rounded-md border border-subtle px-4 py-2">
                  <span className="text-h5-medium text-primary">{report.open_by_status[key]}</span>
                  <Badge size="sm" variant={STATUS_VARIANT[key]} label={t(`sla.status.${key}`)} />
                </div>
              ))}
              <div className="flex flex-col rounded-md border border-subtle px-4 py-2">
                <span className="text-h5-medium text-primary" data-testid="sla-breach-rate">
                  {formatRate(report.totals.breach_rate)}
                </span>
                <span className="text-caption-sm-regular text-tertiary">{t("sla.report.breach_rate_period")}</span>
              </div>
            </div>
          </section>
          <RateTable
            testId="sla-by-policy"
            title={t("sla.report.by_policy")}
            rows={report.by_policy}
            labelOf={(row) => String(row.policy_name || t("sla.no_policy"))}
          />
          <RateTable
            testId="sla-by-customer"
            title={t("sla.report.by_customer")}
            rows={report.by_customer}
            labelOf={(row) => String(row.customer_name)}
          />
          <RateTable
            testId="sla-by-month"
            title={t("sla.report.by_month")}
            rows={report.by_month}
            labelOf={(row) => String(row.month)}
          />
        </>
      )}

      <section className="flex flex-col gap-3" aria-labelledby="sla-timers-heading">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <h4 id="sla-timers-heading" className="text-body-sm-medium text-primary">
            {t("sla.report.timers")}
          </h4>
          <SelectField<string>
            label={t("sla.report.status_filter")}
            size="lg"
            width="auto"
            options={FILTERS.map((value) => ({ value, label: t(`sla.filter.${value}`) }))}
            value={status}
            onValueChange={(next) => next && setStatus(next as TSlaTimerFilter)}
          />
        </div>
        {timers?.length === 0 && <p className="text-body-xs-regular text-tertiary">{t("sla.report.no_timers")}</p>}
        <ul className="flex flex-col divide-y divide-subtle rounded-md border border-subtle">
          {timers?.map((timer) => (
            <li key={timer.id} className="flex flex-col gap-1 p-3" data-testid="sla-report-timer">
              {timer.work_item && (
                <span className="truncate text-body-xs-medium text-primary">
                  {timer.work_item.key} {timer.work_item.name}
                </span>
              )}
              <SlaTimerSummary timer={timer} />
            </li>
          ))}
        </ul>
        {cursor && (
          <Button
            variant="secondary"
            size="sm"
            stretch="auto"
            label={t("sla.report.more")}
            onClick={() => loadTimers(cursor)}
          />
        )}
      </section>
    </section>
  );
}
