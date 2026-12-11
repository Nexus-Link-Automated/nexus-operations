/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useTranslation } from "@plane/i18n";
import type { TWorkspaceDashboardWidgetData } from "@plane/types";
import { formatMinutes, formatRate, formatSeconds, formatValue } from "./helpers";

type TTile = { label: string; value: string };

const num = (value: unknown) => (typeof value === "number" ? value : null);

/** The headline numbers above a widget's chart. */
export function WidgetSummary({ data }: { data: TWorkspaceDashboardWidgetData }) {
  const { t } = useTranslation();
  const s = data.summary;
  const label = (key: string) => t(`workspace_dashboard.summary.${key}`);
  const days = (value: unknown) => formatValue("days", num(value));
  let tiles: TTile[] = [];
  let note: string | null = null;
  switch (data.widget) {
    case "throughput":
      tiles = [
        { label: label("total"), value: String(s.total ?? 0) },
        { label: label("weekly_average"), value: String(s.weekly_average ?? 0) },
      ];
      break;
    case "cycle_time":
      tiles = [
        { label: label("median"), value: days(s.median_days) },
        { label: label("p85"), value: days(s.p85_days) },
        { label: label("lead_median"), value: days(s.lead_median_days) },
        { label: label("without_start"), value: String(s.without_start ?? 0) },
      ];
      break;
    case "work_aging":
      tiles = [
        { label: label("open"), value: String(s.open ?? 0) },
        { label: label("median_age"), value: days(s.median_age_days) },
        { label: label("oldest_age"), value: days(s.oldest_age_days) },
      ];
      break;
    case "time_logged":
      tiles = [{ label: label("total_time"), value: formatMinutes(num(s.total_minutes) ?? 0) }];
      // Everyone's time on the items the viewer sees, the same rule as the project time report.
      note = `${label("includes_others")} ${s.day_field === "created_at" ? label("day_field_note") : ""}`.trim();
      break;
    case "customer_health":
      tiles = [
        { label: label("customers"), value: String(s.customers ?? 0) },
        { label: label("with_open_requests"), value: String(s.with_open_requests ?? 0) },
        { label: label("open_requests"), value: String(s.open_requests ?? 0) },
      ];
      break;
    case "coding_activity":
      tiles = [
        { label: label("jobs"), value: String(s.jobs ?? 0) },
        { label: label("success_rate"), value: formatRate(num(s.success_rate)) },
        {
          label: label("median_run"),
          value: num(s.median_seconds) === null ? "–" : formatSeconds(num(s.median_seconds)!),
        },
      ];
      break;
  }
  return (
    <div className="flex flex-col gap-1">
      <dl className="flex flex-wrap gap-x-6 gap-y-2">
        {tiles.map((tile) => (
          <div key={tile.label} className="flex flex-col">
            <dt className="text-caption-sm-regular text-tertiary">{tile.label}</dt>
            <dd className="text-h5-semibold text-primary tabular-nums">{tile.value}</dd>
          </div>
        ))}
      </dl>
      {note && <p className="text-caption-sm-regular text-tertiary">{note}</p>}
    </div>
  );
}

/** The per-customer table: customer health draws no chart, the numbers are the point. */
export function CustomerHealthTable({ data, title }: { data: TWorkspaceDashboardWidgetData; title: string }) {
  const { t } = useTranslation();
  const rows = data.rows ?? [];
  const head = (key: string) => t(`workspace_dashboard.table.${key}`);
  return (
    <table className="w-full text-left text-caption-sm-regular">
      <caption className="sr-only">{t("workspace_dashboard.table.caption", { title })}</caption>
      <thead>
        <tr className="border-b border-subtle text-tertiary">
          <th scope="col" className="py-1.5 pr-3 font-medium">
            {head("customer")}
          </th>
          <th scope="col" className="py-1.5 pr-3 text-right font-medium">
            {head("open_requests")}
          </th>
          <th scope="col" className="py-1.5 pr-3 text-right font-medium">
            {head("oldest_open")}
          </th>
          <th scope="col" className="py-1.5 pr-3 font-medium">
            <span className="sr-only">
              {head("items_open")} / {head("items_done")}
            </span>
            <span aria-hidden>
              {head("items_open")} · {head("items_done")}
            </span>
          </th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => {
          const open = num(row.items_open) ?? 0;
          const done = num(row.items_done) ?? 0;
          const total = open + done;
          return (
            <tr
              key={String(row.customer_id)}
              className="border-b border-subtle last:border-0"
              data-testid="customer-row"
            >
              <th scope="row" className="font-normal max-w-[12rem] truncate py-1.5 pr-3 text-primary">
                {String(row.name)}
              </th>
              <td className="py-1.5 pr-3 text-right text-primary tabular-nums">{String(row.open_requests ?? 0)}</td>
              <td className="py-1.5 pr-3 text-right text-secondary tabular-nums">
                {row.oldest_open_request_days === null
                  ? "–"
                  : t("workspace_dashboard.days_value", { count: row.oldest_open_request_days })}
              </td>
              <td className="py-1.5 pr-3">
                <div className="flex items-center gap-2">
                  <span className="w-14 shrink-0 text-secondary tabular-nums">
                    {open} · {done}
                  </span>
                  {total > 0 && (
                    // Done vs open as a thin bar; the numbers beside it carry the meaning.
                    <div className="flex h-1.5 w-full max-w-[8rem] gap-0.5 overflow-hidden rounded-sm" aria-hidden>
                      <div
                        className="h-full rounded-sm bg-accent-primary"
                        style={{ width: `${(done / total) * 100}%` }}
                      />
                      <div className="h-full flex-1 rounded-sm bg-layer-3" />
                    </div>
                  )}
                </div>
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/** Coding jobs by agent, and cycle time by group: the numbers behind the chart, always shown. */
export function WidgetRowsTable({ data, title }: { data: TWorkspaceDashboardWidgetData; title: string }) {
  const { t } = useTranslation();
  const rows = data.rows ?? [];
  const head = (key: string) => t(`workspace_dashboard.table.${key}`);
  if (!rows.length) return null;
  if (data.widget === "coding_activity") {
    return (
      <table className="w-full text-left text-caption-sm-regular">
        <caption className="sr-only">{t("workspace_dashboard.table.caption", { title })}</caption>
        <thead>
          <tr className="border-b border-subtle text-tertiary">
            {["agent", "jobs", "succeeded", "success_rate", "median_run"].map((key, i) => (
              <th
                key={key}
                scope="col"
                className={i ? "py-1.5 pr-3 text-right font-medium" : "py-1.5 pr-3 font-medium"}
              >
                {head(key)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={String(row.agent)} className="border-b border-subtle last:border-0" data-testid="agent-row">
              <th scope="row" className="font-normal py-1.5 pr-3 text-primary">
                {String(row.label)}
              </th>
              <td className="py-1.5 pr-3 text-right tabular-nums">{String(row.jobs)}</td>
              <td className="py-1.5 pr-3 text-right tabular-nums">
                {String(row.succeeded)} / {String(row.ended)}
              </td>
              <td className="py-1.5 pr-3 text-right tabular-nums">{formatRate(num(row.success_rate))}</td>
              <td className="py-1.5 pr-3 text-right tabular-nums">
                {num(row.median_seconds) === null ? "–" : formatSeconds(num(row.median_seconds)!)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    );
  }
  return null;
}
