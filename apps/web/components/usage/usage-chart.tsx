/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { ComponentType } from "react";
// plane imports
import { useTranslation } from "@plane/i18n";
import { BarChart } from "@plane/blocks/charts/bar-chart";
import type { TUsageGroup } from "@plane/types";
// local imports
import { fillMonths, formatTokens, monthLabel } from "./helpers";

/** A y-axis tick as "2.5M" rather than "2500000", which the narrow axis would cut off. */
function TokensTick({ x, y, payload }: { x?: number; y?: number; payload?: { value?: number } }) {
  return (
    <g transform={`translate(${x ?? 0},${y ?? 0})`}>
      <text dx={-14} textAnchor="middle" className="fill-tertiary text-body-xs-regular">
        {formatTokens(Number(payload?.value ?? 0))}
      </text>
    </g>
  );
}

type Props = {
  months: TUsageGroup[];
  /** The range shown (`YYYY-MM`): months in it without usage show as 0. */
  from?: string;
  to?: string;
};

/** Tokens per month, as bars, over the range (months without usage at 0). Nothing when no month has usage. */
export function UsageMonthChart({ months, from, to }: Props) {
  const { t } = useTranslation();
  if (!months.length) return null;
  const data = from && to ? fillMonths(months, from, to) : months.map((m) => ({ key: m.key ?? "", tokens: m.tokens }));
  return (
    <div className="rounded-md border border-subtle py-3" data-testid="usage-chart">
      <BarChart
        className="h-[220px] w-full"
        margin={{ top: 10, right: 20, bottom: 5, left: 10 }}
        data={data.map((month) => ({ key: month.key, name: monthLabel(month.key), tokens: month.tokens }))}
        bars={[
          {
            key: "tokens",
            label: t("usage.chart.tokens"),
            stackId: "usage",
            fill: "var(--color-accent-primary, #3f76ff)",
            textClassName: "",
            showPercentage: false,
            showTopBorderRadius: () => true,
            showBottomBorderRadius: () => true,
          },
        ]}
        xAxis={{ key: "name", label: "" }}
        yAxis={{ key: "tokens", label: t("usage.chart.tokens") }}
        customTicks={{ y: TokensTick as ComponentType<unknown> }}
        barSize={24}
      />
    </div>
  );
}
