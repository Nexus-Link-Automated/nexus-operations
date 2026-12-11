/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

// plane imports
import { Badge } from "@makeplane/propel/components/badge";
import { Tooltip } from "@makeplane/propel/components/tooltip";
import { useTranslation } from "@plane/i18n";
import type { TSlaClock, TSlaMetric, TSlaTimer } from "@plane/types";
import { renderFormattedDate } from "@plane/utils";
// local imports
import { STATUS_VARIANT, clockText, timerClocks } from "./helpers";

const DATE_FORMAT = "MMM d, yyyy h:mma";

type ClockProps = { metric: TSlaMetric; clock: TSlaClock; compact?: boolean };

/** One clock: "First response · 2h 10m left", coloured by its status, with the due time on hover. */
export function SlaClockBadge({ metric, clock, compact = false }: ClockProps) {
  const { t } = useTranslation();
  const text = clockText(t, clock);
  const label = compact ? text : `${t(`sla.metric.${metric}`)} · ${text}`;
  const due = clock.stopped_at === null && clock.due_at ? renderFormattedDate(new Date(clock.due_at), DATE_FORMAT) : "";
  const tooltip = [
    t(`sla.metric.${metric}`),
    t(`sla.status.${clock.status}`),
    due ? t("sla.clock.due", { time: due }) : "",
    t("sla.clock.business_time"),
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <Tooltip label={tooltip}>
      <span data-testid={`sla-clock-${metric}`} data-status={clock.status}>
        <Badge size="sm" variant={STATUS_VARIANT[clock.status]} label={label} />
      </span>
    </Tooltip>
  );
}

/** A timer: its policy (and customer, for admins) and each measured clock, the open and most urgent first. */
export function SlaTimerSummary({ timer }: { timer: TSlaTimer }) {
  const { t } = useTranslation();
  const clocks = timerClocks(timer);
  return (
    <div data-testid="sla-timer" data-status={timer.status} className="flex flex-col gap-1.5">
      <span className="truncate text-caption-sm-regular text-tertiary">
        {timer.policy_name || t("sla.no_policy")}
        {timer.customer ? ` · ${timer.customer.name}` : ""}
        {timer.customer_request ? ` · ${timer.customer_request.name}` : ""}
        {timer.reopened_count > 0 ? ` · ${t("sla.reopened", { count: timer.reopened_count })}` : ""}
      </span>
      <div className="flex flex-wrap gap-1.5">
        {clocks.map(({ metric, clock }) => (
          <SlaClockBadge key={metric} metric={metric} clock={clock} />
        ))}
      </div>
    </div>
  );
}
