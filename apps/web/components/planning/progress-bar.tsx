/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { STATE_GROUPS } from "@plane/constants";
import { useTranslation } from "@plane/i18n";
import type { TPlanningProgress } from "@plane/types";
import { cn } from "@plane/utils";
// local imports
import { progressPercent } from "./helpers";

const ORDER = ["completed", "cancelled", "started", "unstarted", "backlog"] as const;

type Props = {
  progress: TPlanningProgress | undefined;
  /** Shows the count per state group under the bar (the detail pages). */
  showBreakdown?: boolean;
  className?: string;
};

/**
 * The linked work items by state group: one bar, segment per group, and "n% done (x of y)". Done counts completed and
 * cancelled work items, as Plane's cycle and module progress do.
 */
export function PlanningProgressBar({ progress, showBreakdown = false, className }: Props) {
  const { t } = useTranslation();
  const total = progress?.total ?? 0;
  const done = (progress?.completed ?? 0) + (progress?.cancelled ?? 0);
  const percent = progressPercent(progress);

  return (
    <div className={cn("flex min-w-32 flex-col gap-1", className)}>
      <div
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        aria-label={t("planning.progress.aria", { percent })}
        className="flex h-1.5 w-full overflow-hidden rounded-full bg-layer-3"
      >
        {total > 0 &&
          ORDER.map((group) =>
            progress && progress[group] > 0 ? (
              <span
                key={group}
                data-group={group}
                className="h-full"
                style={{ width: `${(progress[group] / total) * 100}%`, backgroundColor: STATE_GROUPS[group].color }}
              />
            ) : null
          )}
      </div>
      <span className="text-caption-sm-regular text-tertiary">
        {total === 0 ? t("planning.progress.empty") : t("planning.progress.summary", { percent, done, total })}
      </span>
      {showBreakdown && total > 0 && (
        <ul className="flex flex-wrap gap-x-3 gap-y-1">
          {ORDER.map((group) => (
            <li key={group} className="flex items-center gap-1 text-caption-sm-regular text-secondary">
              <span className="size-2 rounded-full" style={{ backgroundColor: STATE_GROUPS[group].color }} />
              {t(`planning.state_groups.${group}`)}: {progress?.[group] ?? 0}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
