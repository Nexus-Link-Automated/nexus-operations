/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { TMyUsage, TUsageGroup, TUsageMetrics, TUsageSummary } from "@plane/types";

/** Test data shared by the usage component tests. */

export const metrics = (overrides: Partial<TUsageMetrics> = {}): TUsageMetrics => ({
  runs: 0,
  coding_jobs: 0,
  agent_turns: 0,
  input_tokens: 0,
  output_tokens: 0,
  cached_read_tokens: 0,
  cached_write_tokens: 0,
  tokens: 0,
  cost_usd: null,
  duration_ms: 0,
  untracked_runs: 0,
  unpriced_runs: 0,
  ...overrides,
});

export const group = (key: string, label: string, overrides: Partial<TUsageMetrics> = {}): TUsageGroup => ({
  key,
  label,
  ...metrics(overrides),
});

export const summary = (overrides: Partial<TUsageSummary> = {}): TUsageSummary => ({
  timezone: "UTC",
  from: "2026-12",
  to: "2026-12",
  group_by: "member",
  totals: metrics(),
  results: [],
  ...overrides,
});

export const myUsage = (overrides: Partial<TMyUsage> = {}): TMyUsage => ({
  ...summary({ group_by: "month", from: "2026-07" }),
  caps: [],
  ...overrides,
});
