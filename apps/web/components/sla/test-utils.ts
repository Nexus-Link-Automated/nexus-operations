/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { vi } from "vitest";
import type { TSlaClock, TSlaPolicy, TSlaTimer } from "@plane/types";
import type { TSlaStoreService } from "@/store/sla-policy.store";

/** Test data and fakes shared by the SLA tests. */

export const makePolicy = (id: string, overrides: Partial<TSlaPolicy> = {}): TSlaPolicy => ({
  id,
  name: `Policy ${id}`,
  description: "",
  enabled: true,
  sort_order: 1000,
  version: 1,
  match: {},
  first_response_minutes: 60,
  resolution_minutes: 480,
  use_business_hours: false,
  timezone: "UTC",
  business_hours: [],
  holidays: [],
  pause_states: [],
  warning_percent: 80,
  escalation: { channel_id: null, notify_assignees: true, on_warning: true, on_breach: true },
  created_at: "2026-12-01T10:00:00Z",
  updated_at: "2026-12-01T10:00:00Z",
  ...overrides,
});

export const makeClock = (overrides: Partial<TSlaClock> = {}): TSlaClock => ({
  status: "running",
  target_minutes: 60,
  elapsed_seconds: 600,
  remaining_seconds: 3000,
  due_at: "2026-12-10T10:00:00Z",
  warn_at: "2026-12-10T09:48:00Z",
  stopped_at: null,
  warned_at: null,
  breached_at: null,
  ...overrides,
});

export const makeTimer = (id: string, overrides: Partial<TSlaTimer> = {}): TSlaTimer => ({
  id,
  status: "running",
  paused: false,
  closed: false,
  reopened_count: 0,
  started_at: "2026-12-10T09:00:00Z",
  policy: { id: "p1", name: "Gold" },
  policy_name: "Gold",
  work_item: { id: "w1", project_id: "pr1", key: "APP-1", name: "Login broken" },
  customer: { id: "c1", name: "ACME" },
  customer_request: { id: "cr1", name: "Login broken" },
  first_response: makeClock(),
  resolution: makeClock({ target_minutes: 480, remaining_seconds: 27000, due_at: "2026-12-10T17:00:00Z" }),
  updated_at: "2026-12-10T09:10:00Z",
  ...overrides,
});

export const fakeSlaService = (overrides: Partial<Record<keyof TSlaStoreService, unknown>> = {}) =>
  ({
    listPolicies: vi.fn().mockResolvedValue([]),
    createPolicy: vi.fn(async (_slug: string, data: Partial<TSlaPolicy>) => makePolicy("new", data)),
    updatePolicy: vi.fn(async (_slug: string, id: string, data: Partial<TSlaPolicy>) => makePolicy(id, data)),
    deletePolicy: vi.fn().mockResolvedValue(undefined),
    reorderPolicies: vi.fn(async (_slug: string, ids: string[]) => ids.map((id) => makePolicy(id))),
    ...overrides,
  }) as unknown as TSlaStoreService & Record<keyof TSlaStoreService, ReturnType<typeof vi.fn>>;
