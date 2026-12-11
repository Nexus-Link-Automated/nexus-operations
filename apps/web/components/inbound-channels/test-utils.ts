/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { Mock } from "vitest";
import { vi } from "vitest";
import type { TInboundChannel, TIntakeSuggestion } from "@plane/types";
import type { TInboundChannelStoreService } from "@/store/inbound-channel.store";

/** Test data and fakes shared by the intake channel tests. */

export const makeChannel = (id: string, overrides: Partial<TInboundChannel> = {}): TInboundChannel => ({
  id,
  workspace_id: "ws",
  project_id: "p1",
  kind: "imap",
  name: `Channel ${id}`,
  is_enabled: true,
  ai_triage: true,
  auto_apply_suggestions: false,
  match_customers: true,
  status: "ok",
  last_error: "",
  last_error_at: null,
  last_success_at: "2026-12-10T10:00:00Z",
  consecutive_failures: 0,
  created_at: "2026-12-10T09:00:00Z",
  updated_at: "2026-12-10T10:00:00Z",
  ai_available: true,
  imap_host: "imap.example.com",
  imap_port: 993,
  imap_security: "ssl",
  imap_username: "support@example.com",
  has_password: true,
  imap_folder: "INBOX",
  imap_processed_folder: "",
  poll_interval_seconds: 300,
  ...overrides,
});

export const makeSuggestion = (id: string, overrides: Partial<TIntakeSuggestion> = {}): TIntakeSuggestion => ({
  id,
  issue_id: "w1",
  kind: "label",
  label: { id: "l1", name: "bug", color: "#ff0000" },
  priority: null,
  duplicate_of: null,
  reason: "Looks like a crash.",
  status: "open",
  auto_applied: false,
  decided_by: null,
  decided_at: null,
  created_at: "2026-12-10T10:00:00Z",
  ...overrides,
});

export type TFakeInboundService = { [K in keyof TInboundChannelStoreService]: Mock<TInboundChannelStoreService[K]> };

export const fakeInboundService = (overrides: Partial<TInboundChannelStoreService> = {}): TFakeInboundService =>
  ({
    list: vi.fn().mockResolvedValue([]),
    create: vi.fn(),
    update: vi.fn(),
    remove: vi.fn().mockResolvedValue(undefined),
    rotate: vi.fn(),
    testConnection: vi.fn().mockResolvedValue({ ok: true, unseen: 0 }),
    pollNow: vi.fn().mockResolvedValue(undefined),
    messages: vi.fn().mockResolvedValue({ results: [], next_before: null }),
    suggestions: vi.fn().mockResolvedValue({ ai_available: true, results: [] }),
    refreshSuggestions: vi.fn().mockResolvedValue(undefined),
    decide: vi.fn(),
    ...overrides,
  }) as TFakeInboundService;
