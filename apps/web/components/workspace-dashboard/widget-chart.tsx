/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useMemo } from "react";
import { BarChart } from "@plane/blocks/charts/bar-chart";
import { useTranslation } from "@plane/i18n";
import type { TBarItem, TWorkspaceDashboardWidgetData } from "@plane/types";
import { cn } from "@plane/utils";
import type { TColouredSeries } from "./helpers";
import { colourSeries, formatValue, formatWeek, seriesDataKey, toChartRows } from "./helpers";
import { seriesColour } from "./palette";

type Props = {
  title: string;
  data: TWorkspaceDashboardWidgetData;
  /** Show the table instead of the chart (the table is always there for screen readers). */
  asTable: boolean;
  dark: boolean;
};

/** The category labels a widget's x axis shows: weeks, age buckets, or names. */
const useCategoryLabel = (data: TWorkspaceDashboardWidgetData) => {
  const { t } = useTranslation();
  return (category: string) => {
    if (data.widget === "work_aging") return t(`workspace_dashboard.age_buckets.${category}`);
    if (/^\d{4}-\d{2}-\d{2}$/.test(category)) return formatWeek(category);
    return category;
  };
};

/** A chart value: hours for time (the API counts minutes), as given otherwise. */
const chartValue = (data: TWorkspaceDashboardWidgetData, value: number | null) =>
  data.unit === "minutes" ? Math.round(((value ?? 0) / 60) * 100) / 100 : (value ?? 0);

export function WidgetChart({ title, data, asTable, dark }: Props) {
  const { t } = useTranslation();
  const categoryLabel = useCategoryLabel(data);
  const series: TColouredSeries[] = useMemo(() => {
    const named = data.series.map((s) => ({
      ...s,
      label: s.key === null && data.widget === "time_logged" ? t("workspace_dashboard.unknown_member") : s.label,
    }));
    // Median vs 85th percentile is not a set of groups: keep the API's order.
    if (data.chart === "bar") return named.map((s, slot) => ({ ...s, slot }));
    return colourSeries(named, t("workspace_dashboard.other"), data.params.group_by);
  }, [data, t]);

  const rows = useMemo(
    () =>
      toChartRows(
        data.categories,
        series.map((s) => ({ ...s, values: s.values.map((v) => chartValue(data, v)) })),
        categoryLabel
      ),
    [data, series, categoryLabel]
  );

  // Only the top segment of a stack gets the rounded data end.
  const topKey = useMemo(() => {
    const tops: Record<string, string> = {};
    for (const row of rows) {
      series.forEach((_, index) => {
        const key = seriesDataKey(index);
        if (Number(row[key]) > 0) tops[String(row.key)] = key;
      });
    }
    return tops;
  }, [rows, series]);

  const bars: TBarItem<string>[] = useMemo(
    () =>
      series.map((s, index) => ({
        key: seriesDataKey(index),
        label: s.label,
        // Stacked groups share one stack; median and 85th percentile stand side by side.
        stackId: data.chart === "stacked_bar" ? "stack" : `bar-${index}`,
        fill: seriesColour(s.slot, dark),
        textClassName: "",
        showPercentage: false,
        showTopBorderRadius: (barKey: string, payload: { key: string }) =>
          data.chart !== "stacked_bar" || topKey[payload.key] === barKey,
        showBottomBorderRadius: () => false,
      })),
    [series, data.chart, dark, topKey]
  );

  const unitLabel =
    data.unit === "minutes" ? t("workspace_dashboard.units.hours") : t(`workspace_dashboard.units.${data.unit}`);
  const firstColumn =
    data.widget === "work_aging"
      ? t("workspace_dashboard.table.age")
      : data.chart === "bar"
        ? t("workspace_dashboard.table.group")
        : t("workspace_dashboard.table.week");

  const table = (
    <table className={cn("w-full text-left text-caption-sm-regular", { "sr-only": !asTable })}>
      <caption className="sr-only">{t("workspace_dashboard.table.caption", { title })}</caption>
      <thead>
        <tr className="border-b border-subtle text-tertiary">
          <th scope="col" className="py-1.5 pr-3 font-medium">
            {firstColumn}
          </th>
          {series.map((s) => (
            <th key={`${s.key}-${s.slot}`} scope="col" className="py-1.5 pr-3 text-right font-medium">
              {s.label}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {data.categories.map((category, i) => (
          <tr key={category} className="border-b border-subtle last:border-0">
            <th scope="row" className="font-normal py-1.5 pr-3 text-secondary">
              {categoryLabel(category)}
            </th>
            {series.map((s) => (
              <td key={`${s.key}-${s.slot}`} className="py-1.5 pr-3 text-right text-primary tabular-nums">
                {formatValue(data.unit, s.values[i])}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      {!asTable && (
        <div role="img" aria-label={t("workspace_dashboard.chart_label", { title })} className="min-h-0 flex-1">
          <BarChart
            className="h-full w-full"
            data={rows}
            bars={bars}
            barSize={data.chart === "stacked_bar" ? 20 : 16}
            xAxis={{ key: "name", dy: 30 }}
            yAxis={{ key: "value", label: unitLabel, allowDecimals: data.unit !== "items" && data.unit !== "jobs" }}
            legend={series.length > 1 ? { align: "center", verticalAlign: "bottom", layout: "horizontal" } : undefined}
            margin={{ bottom: 40, left: 10, right: 10 }}
          />
        </div>
      )}
      <div className={cn({ "vertical-scrollbar scrollbar-sm overflow-auto": asTable })}>{table}</div>
    </div>
  );
}
