/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

// plane imports
import { Badge } from "@makeplane/propel/components/badge";
import { useTranslation } from "@plane/i18n";
import type { TUsageGroup, TUsageGroupBy, TUsageMetrics } from "@plane/types";
// components
import type { DataTableColumn } from "@/components/common/data-table";
import { DataTable } from "@/components/common/data-table";
// local imports
import { formatCost, formatDuration, formatTokens, monthLabel } from "./helpers";

type Props = {
  rows: TUsageGroup[];
  groupBy: TUsageGroupBy;
};

/** Usage grouped one way (by member, agent, project, model or month): runs, tokens, estimated cost, time. */
export function UsageTable({ rows, groupBy }: Props) {
  const { t } = useTranslation();
  const columns: DataTableColumn<TUsageGroup>[] = [
    {
      key: "label",
      content: t(`usage.group_by.${groupBy}`),
      tdRender: (row) => (
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="truncate text-body-xs-medium text-primary">
            {groupBy === "month" ? monthLabel(row.key) : row.label || t("usage.unknown")}
          </span>
          {row.is_bot && <Badge size="xs" variant="purple" label={t("usage.bot")} />}
        </span>
      ),
    },
    {
      key: "runs",
      content: t("usage.columns.runs"),
      tdRender: (row) => (
        <span className="text-body-xs-regular text-primary" title={t("usage.columns.runs_hint", row)}>
          {row.runs}
        </span>
      ),
    },
    {
      key: "tokens",
      content: t("usage.columns.tokens"),
      tdRender: (row) => <TokensCell metrics={row} />,
    },
    {
      key: "cost",
      content: t("usage.columns.cost"),
      tdRender: (row) => <span className="text-body-xs-regular text-primary">{formatCost(row.cost_usd)}</span>,
    },
    {
      key: "duration",
      content: t("usage.columns.duration"),
      tdRender: (row) => <span className="text-body-xs-regular text-primary">{formatDuration(row.duration_ms)}</span>,
    },
  ];
  return (
    <DataTable
      columns={columns}
      data={rows}
      keyExtractor={(row) => `${row.key ?? "none"}:${row.label}`}
      getRowProps={(row) => ({ "data-testid": "usage-row", "data-key": row.key ?? "" })}
    />
  );
}

function TokensCell({ metrics }: { metrics: TUsageMetrics }) {
  const { t } = useTranslation();
  if (metrics.runs > 0 && metrics.untracked_runs === metrics.runs) {
    return <span className="text-body-xs-regular text-tertiary">{t("usage.not_reported")}</span>;
  }
  return (
    <span
      className="text-body-xs-regular text-primary"
      title={t("usage.columns.tokens_hint", {
        input: formatTokens(metrics.input_tokens),
        output: formatTokens(metrics.output_tokens),
        cached: formatTokens(metrics.cached_read_tokens),
      })}
    >
      {formatTokens(metrics.tokens)}
    </span>
  );
}

/** What the totals leave out: runs without token counts, and runs whose model has no price. */
export function UsageNotes({ totals }: { totals: TUsageMetrics }) {
  const { t } = useTranslation();
  if (!totals.untracked_runs && !totals.unpriced_runs) return null;
  return (
    <ul className="flex flex-col gap-1 text-caption-md-regular text-tertiary" data-testid="usage-notes">
      {totals.untracked_runs > 0 && <li>{t("usage.notes.untracked", { count: totals.untracked_runs })}</li>}
      {totals.unpriced_runs > 0 && <li>{t("usage.notes.unpriced", { count: totals.unpriced_runs })}</li>}
    </ul>
  );
}

/** The period's totals as a row of figures. */
export function UsageTotals({ totals }: { totals: TUsageMetrics }) {
  const { t } = useTranslation();
  const figures: [string, string][] = [
    [t("usage.totals.coding_jobs"), String(totals.coding_jobs)],
    [t("usage.totals.agent_turns"), String(totals.agent_turns)],
    [t("usage.totals.tokens"), formatTokens(totals.tokens)],
    [t("usage.totals.cost"), formatCost(totals.cost_usd)],
    [t("usage.totals.duration"), formatDuration(totals.duration_ms)],
  ];
  return (
    <dl className="grid grid-cols-2 gap-3 sm:grid-cols-5" data-testid="usage-totals">
      {figures.map(([label, value]) => (
        <div key={label} className="flex flex-col gap-0.5 rounded-md border border-subtle px-3 py-2">
          <dt className="text-caption-sm-regular text-tertiary">{label}</dt>
          <dd className="text-body-sm-medium text-primary">{value}</dd>
        </div>
      ))}
    </dl>
  );
}
