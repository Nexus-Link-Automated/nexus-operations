/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useState } from "react";
// plane imports
import type { TSlaTimer } from "@plane/types";
// local imports
import { slaService } from "./service";

/** Pages of 100 read at most: a customer with more requests under a policy than this shows the newest ones' badges. */
const MAX_PAGES = 5;

/**
 * The SLA timers of one customer's requests, by request id, for the rows of the customer's Requests tab: one
 * `sla/timers/?customer_id=` call (paged) instead of one per row. Only when `enabled` (workspace admins: the timers
 * are theirs to read); empty while loading, when disabled, or when the API refuses. `reloadKey` reloads, e.g. when
 * the requests change (a new request may start a timer).
 */
export function useCustomerRequestTimers(
  workspaceSlug: string,
  customerId: string,
  enabled: boolean,
  reloadKey = ""
): Record<string, TSlaTimer> {
  const [timers, setTimers] = useState<Record<string, TSlaTimer>>({});

  useEffect(() => {
    if (!enabled) {
      setTimers({});
      return;
    }
    let alive = true;
    const load = async () => {
      const byRequest: Record<string, TSlaTimer> = {};
      let cursor: string | null = null;
      for (let page = 0; page < MAX_PAGES; page++) {
        // oxlint-disable-next-line no-await-in-loop -- each page needs the previous page's cursor
        const result = await slaService.listTimers(workspaceSlug, { customer_id: customerId, cursor, perPage: 100 });
        for (const timer of result.results) {
          const requestId = timer.customer_request?.id;
          // Newest first: keep the first timer seen for a request.
          if (requestId && !byRequest[requestId]) byRequest[requestId] = timer;
        }
        cursor = result.nextCursor;
        if (!cursor) break;
      }
      return byRequest;
    };
    load()
      .then((byRequest) => {
        if (alive) setTimers(byRequest);
        return byRequest;
      })
      .catch(() => {
        if (alive) setTimers({});
      });
    return () => {
      alive = false;
    };
  }, [workspaceSlug, customerId, enabled, reloadKey]);

  return timers;
}
