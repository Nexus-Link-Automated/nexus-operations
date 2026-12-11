/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useState } from "react";
import { observer } from "mobx-react";
// plane imports
import { useTranslation } from "@plane/i18n";
import type { TUsageCapStatus } from "@plane/types";
import { renderFormattedDate } from "@plane/utils";
// hooks
import { useUsage } from "@/hooks/store/use-usage";
// local imports
import { capPercent, formatMeasure } from "./helpers";
import { UsageMonthChart } from "./usage-chart";
import { UsageNotes, UsageTable, UsageTotals } from "./usage-table";

/** Profile → Usage: your own coding jobs and agent turns over the last 6 months, and the caps that apply to you. */
export const MyUsage = observer(function MyUsage({ workspaceSlug }: { workspaceSlug: string }) {
  const { t } = useTranslation();
  const { mine, fetchMine } = useUsage();
  const [loadFailed, setLoadFailed] = useState(false);
  const usage = mine[workspaceSlug];

  useEffect(() => {
    fetchMine(workspaceSlug)
      .then(() => setLoadFailed(false))
      .catch(() => setLoadFailed(true));
  }, [fetchMine, workspaceSlug]);

  if (loadFailed) return <p className="text-caption-md-regular text-danger-primary">{t("usage.load_failed")}</p>;
  if (!usage) return null;
  const months = usage.results ?? [];
  return (
    <div className="flex flex-col gap-6" data-testid="my-usage">
      <section className="flex flex-col gap-3" aria-labelledby="my-usage-caps">
        <h3 id="my-usage-caps" className="text-h6-medium text-primary">
          {t("usage.my.caps_title")}
        </h3>
        {usage.caps.length === 0 ? (
          <p className="text-caption-md-regular text-tertiary">{t("usage.my.no_caps")}</p>
        ) : (
          <ul className="flex flex-col gap-3">
            {usage.caps.map((cap) => (
              <CapMeter key={`${cap.cap_id}:${cap.measure}`} cap={cap} />
            ))}
          </ul>
        )}
      </section>
      <section className="flex flex-col gap-3" aria-labelledby="my-usage-months">
        <h3 id="my-usage-months" className="text-h6-medium text-primary">
          {t("usage.chart.title")}
        </h3>
        <p className="text-caption-sm-regular text-tertiary">
          {t("usage.period", { from: usage.from, to: usage.to, timezone: usage.timezone })}
        </p>
        <UsageTotals totals={usage.totals} />
        {months.length === 0 ? (
          <p className="text-caption-md-regular text-tertiary">{t("usage.empty")}</p>
        ) : (
          <>
            <UsageMonthChart months={months} from={usage.from} to={usage.to} />
            <UsageTable rows={months} groupBy="month" />
          </>
        )}
        <UsageNotes totals={usage.totals} />
      </section>
    </div>
  );
});

function CapMeter({ cap }: { cap: TUsageCapStatus }) {
  const { t } = useTranslation();
  const percent = capPercent(cap);
  const label = t(`usage.measure.${cap.measure}`);
  return (
    <li className="flex flex-col gap-1" data-testid="usage-cap-meter">
      <div className="flex items-center justify-between gap-2 text-caption-md-regular">
        <span className="text-primary">
          {label} · {t(cap.scope === "workspace" ? "usage.caps.scope.workspace" : "usage.my.yours")}
        </span>
        <span className={cap.reached ? "text-danger-primary" : "text-secondary"}>
          {t("usage.my.used_of", {
            used: formatMeasure(cap.measure, cap.used),
            limit: formatMeasure(cap.measure, cap.limit),
          })}
        </span>
      </div>
      <div
        className="h-1.5 w-full overflow-hidden rounded-full bg-layer-3"
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
      >
        <div
          className={cap.reached ? "h-full bg-danger-primary" : "h-full bg-accent-primary"}
          style={{ width: `${percent}%` }}
        />
      </div>
      <span className="text-caption-sm-regular text-tertiary">
        {cap.reached ? `${t("usage.my.reached")} · ` : ""}
        {t("usage.my.resets", { date: renderFormattedDate(new Date(cap.resets_at)) ?? "" })}
      </span>
    </li>
  );
}
