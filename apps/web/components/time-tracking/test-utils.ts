/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { Mock } from "vitest";
import { vi } from "vitest";
import type { TMyWorkLogs, TWorkLog, TWorkLogEntry, TWorkLogReport } from "@plane/types";
import type { TTimeLogStoreService } from "@/store/time-log.store";

/** Test data and fakes shared by the time log store and component tests. */

export const makeLog = (id: string, overrides: Partial<TWorkLog> = {}): TWorkLog => ({
  id,
  description: "",
  duration: 30,
  logged_on: "2026-12-09",
  logged_by: "u1",
  issue_id: "w1",
  project_id: "p1",
  workspace_id: "ws",
  created_at: "2026-12-09T10:00:00Z",
  updated_at: "2026-12-09T10:00:00Z",
  created_by: "u1",
  updated_by: "u1",
  ...overrides,
});

export const makeEntry = (id: string, overrides: Partial<TWorkLogEntry> = {}): TWorkLogEntry => ({
  ...makeLog(id),
  work_item: { id: "w1", name: "Checkout", sequence_id: 7, project_id: "p1", project_identifier: "NX" },
  ...overrides,
});

export const makeMine = (overrides: Partial<TMyWorkLogs> = {}): TMyWorkLogs => ({
  date_from: "2026-12-07",
  date_to: "2026-12-13",
  total_duration: 0,
  entry_count: 0,
  truncated: false,
  results: [],
  ...overrides,
});

export const makeReport = (overrides: Partial<TWorkLogReport> = {}): TWorkLogReport => ({
  project_id: "p1",
  date_from: "2026-12-07",
  date_to: "2026-12-13",
  total_duration: 0,
  entry_count: 0,
  by_member: [],
  by_work_item: [],
  ...overrides,
});

export type TFakeTimeLogService = { [K in keyof TTimeLogStoreService]: Mock<TTimeLogStoreService[K]> };

export const fakeTimeLogService = (overrides: Partial<TTimeLogStoreService> = {}): TFakeTimeLogService =>
  ({
    list: vi.fn().mockResolvedValue([]),
    create: vi.fn(),
    update: vi.fn(),
    remove: vi.fn().mockResolvedValue(undefined),
    mine: vi.fn().mockResolvedValue(makeMine()),
    report: vi.fn().mockResolvedValue(makeReport()),
    ...overrides,
  }) as TFakeTimeLogService;
