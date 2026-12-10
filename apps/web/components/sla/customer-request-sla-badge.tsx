/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useState } from "react";
// plane imports
import type { TSlaTimer } from "@plane/types";
// local imports
import { timerClocks } from "./helpers";
import { slaService } from "./service";
import { SlaClockBadge } from "./sla-badge";

type Props =
  | { timer: TSlaTimer; workspaceSlug?: never; customerRequestId?: never }
  | { timer?: never; workspaceSlug: string; customerRequestId: string };

/**
 * The SLA status of one customer request, for a row in the Customers screens: its most urgent clock as a compact
 * badge. Give it the timer (when the screen loaded the customer's timers with one `sla/timers/?customer_id=` call),
 * or the request id to load it (workspace admins: the Customers screens are admin-only). Nothing when the request
 * has no timer or the API refuses.
 */
export function CustomerRequestSlaBadge(props: Props) {
  const [loaded, setLoaded] = useState<TSlaTimer | null>(null);
  const { workspaceSlug, customerRequestId } = props;

  useEffect(() => {
    if (props.timer || !workspaceSlug || !customerRequestId) return;
    let alive = true;
    slaService
      .listTimers(workspaceSlug, { customer_request_id: customerRequestId })
      .then((page) => {
        if (alive) setLoaded(page.results[0] ?? null);
        return page;
      })
      .catch(() => {
        if (alive) setLoaded(null);
      });
    return () => {
      alive = false;
    };
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- reload only when the request changes
  }, [workspaceSlug, customerRequestId]);

  const timer = props.timer ?? loaded;
  const first = timer ? timerClocks(timer)[0] : undefined;
  if (!first) return null;
  return (
    <span data-testid="customer-request-sla">
      <SlaClockBadge metric={first.metric} clock={first.clock} />
    </span>
  );
}
