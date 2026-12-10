/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

// plane imports
import { useTranslation } from "@plane/i18n";
import { BarChart } from "@plane/blocks/charts/bar-chart";
import type { TUsageGroup } from "@plane/types";
// local imports
import { monthLabel } from "./helpers";

/** Tokens per month, as bars. Months without usage are absent (the API only returns months with records). */
export function UsageMonthChart({ months }: { months: TUsageGroup[] }) {
  const { t } = useTranslation();
  if (!months.length) return null;
  return (
    <div className="rounded-md border border-subtle py-3" data-testid="usage-chart">
      <BarChart
        className="h-[220px] w-full"
        margin={{ top: 10, right: 20, bottom: 5, left: 0 }}
        data={months.map((month) => ({ key: month.key ?? "", name: monthLabel(month.key), tokens: month.tokens }))}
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
        barSize={24}
      />
    </div>
  );
}
