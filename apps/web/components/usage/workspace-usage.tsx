/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useMemo, useState } from "react";
import { observer } from "mobx-react";
// plane imports
import { SelectField } from "@makeplane/propel/components/select-field";
import { useTranslation } from "@plane/i18n";
import type { TUsageGroupBy, TUsageQuery } from "@plane/types";
// hooks
import { useUsage } from "@/hooks/store/use-usage";
// local imports
import { UsageCapsEditor } from "./caps-editor";
import { monthsBack } from "./helpers";
import { UsageMonthChart } from "./usage-chart";
import { UsageNotes, UsageTable, UsageTotals } from "./usage-table";

const GROUPS: TUsageGroupBy[] = ["member", "agent", "project", "model"];
const RANGES = [1, 3, 6, 12] as const;

/**
 * Workspace settings → Usage, for workspace admins: the workspace's coding jobs and agent turns over a range of
 * months (totals, tokens per month, and a table per member, agent, project or model), and the monthly caps.
 * Cost is estimated from God mode's price table and shows "–" until a model has a price.
 */
export const WorkspaceUsage = observer(function WorkspaceUsage({
  workspaceSlug,
  timeZone,
}: {
  workspaceSlug: string;
  /** The workspace's time zone: its months are the ones the API counts in. */
  timeZone?: string;
}) {
  const { t } = useTranslation();
  const { getSummary, fetchSummary } = useUsage();
  const [groupBy, setGroupBy] = useState<TUsageGroupBy>("member");
  const [months, setMonths] = useState<number>(1);
  const [loadFailed, setLoadFailed] = useState(false);
  const from = monthsBack(months, undefined, timeZone);
  const sixMonthsFrom = monthsBack(6, undefined, timeZone);
  const byMonthQuery: TUsageQuery = useMemo(() => ({ group_by: "month", from: sixMonthsFrom }), [sixMonthsFrom]);
  const groupedQuery: TUsageQuery = useMemo(() => ({ group_by: groupBy, from }), [groupBy, from]);

  useEffect(() => {
    Promise.all([fetchSummary(workspaceSlug, byMonthQuery), fetchSummary(workspaceSlug, groupedQuery)])
      .then(() => setLoadFailed(false))
      .catch(() => setLoadFailed(true));
  }, [fetchSummary, workspaceSlug, byMonthQuery, groupedQuery]);

  const byMonth = getSummary(workspaceSlug, byMonthQuery);
  const grouped = getSummary(workspaceSlug, groupedQuery);

  return (
    <div className="flex flex-col gap-8">
      {loadFailed && <p className="text-caption-md-regular text-danger-primary">{t("usage.load_failed")}</p>}
      <section className="flex flex-col gap-3" aria-labelledby="usage-by-month">
        <h3 id="usage-by-month" className="text-h6-medium text-primary">
          {t("usage.chart.title")}
        </h3>
        {byMonth && byMonth.totals.runs === 0 && (
          <p className="text-caption-md-regular text-tertiary">{t("usage.empty")}</p>
        )}
        {byMonth && <UsageMonthChart months={byMonth.results ?? []} from={byMonth.from} to={byMonth.to} />}
      </section>
      <section className="flex flex-col gap-3" aria-labelledby="usage-breakdown">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <h3 id="usage-breakdown" className="text-h6-medium text-primary">
            {t("usage.breakdown")}
          </h3>
          <div className="flex flex-wrap gap-3">
            <SelectField<string>
              label={t("usage.range.label")}
              size="md"
              width="fit"
              options={RANGES.map((value) => ({ value: String(value), label: t(`usage.range.${value}`) }))}
              value={String(months)}
              onValueChange={(value) => {
                if (value) setMonths(Number(value));
              }}
            />
            <SelectField<string>
              label={t("usage.group_by.label")}
              size="md"
              width="fit"
              options={GROUPS.map((value) => ({ value, label: t(`usage.group_by.${value}`) }))}
              value={groupBy}
              onValueChange={(value) => {
                if (value) setGroupBy(value as TUsageGroupBy);
              }}
            />
          </div>
        </div>
        {grouped && (
          <>
            <p className="text-caption-sm-regular text-tertiary">
              {t("usage.period", { from: grouped.from, to: grouped.to, timezone: grouped.timezone })}
            </p>
            <UsageTotals totals={grouped.totals} />
            {(grouped.results ?? []).length > 0 ? (
              <UsageTable rows={grouped.results ?? []} groupBy={groupBy} />
            ) : (
              <p className="text-caption-md-regular text-tertiary">{t("usage.empty")}</p>
            )}
            <UsageNotes totals={grouped.totals} />
          </>
        )}
      </section>
      <UsageCapsEditor workspaceSlug={workspaceSlug} />
    </div>
  );
});
