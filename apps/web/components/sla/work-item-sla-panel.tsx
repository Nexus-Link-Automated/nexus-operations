/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useState } from "react";
// plane imports
import { useTranslation } from "@plane/i18n";
import type { TSlaTimer } from "@plane/types";
// local imports
import { slaService } from "./service";
import { SlaTimerSummary } from "./sla-badge";

type Props = {
  workspaceSlug: string;
  projectId: string;
  issueId: string;
};

/** Every minute while a timer is open: its clocks move on. */
const REFRESH_MS = 60_000;

/**
 * The SLA timers of the customer requests this work item is linked to: per timer its policy and each clock's status
 * (time left in business time, overdue, paused, met, breached). Shown on the detail sidebar and the peek. Renders
 * nothing when there is no timer or the API refuses (guests). Refreshes every minute while a timer is open; stops
 * after a refusal or once nothing is open.
 */
export function WorkItemSlaPanel({ workspaceSlug, projectId, issueId }: Props) {
  const { t } = useTranslation();
  const [timers, setTimers] = useState<TSlaTimer[]>([]);

  useEffect(() => {
    let alive = true;
    let interval: ReturnType<typeof setInterval> | undefined;
    const load = () =>
      slaService
        .getWorkItemTimers(workspaceSlug, projectId, issueId)
        .then((result) => {
          if (alive) setTimers(result);
          // Nothing open (no customer request, or all resolved): nothing moves, so stop asking.
          if (!result.some((timer) => !timer.closed)) clearInterval(interval);
          return result;
        })
        .catch(() => {
          // Refused (a guest) or failing: show nothing and stop asking.
          if (alive) setTimers([]);
          clearInterval(interval);
        });
    void load();
    interval = setInterval(() => void load(), REFRESH_MS);
    return () => {
      alive = false;
      clearInterval(interval);
    };
  }, [workspaceSlug, projectId, issueId]);

  if (timers.length === 0) return null;

  return (
    <section className="flex flex-col gap-3" aria-label={t("sla.panel.title")} data-testid="work-item-sla">
      <h5 className="text-body-sm-semibold text-primary">{t("sla.panel.title")}</h5>
      <ul className="flex flex-col gap-2">
        {timers.map((timer) => (
          <li key={timer.id} className="rounded-md border border-subtle px-3 py-2">
            <SlaTimerSummary timer={timer} />
          </li>
        ))}
      </ul>
    </section>
  );
}
