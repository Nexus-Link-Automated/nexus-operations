/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { Mock } from "vitest";
import { vi } from "vitest";
import type {
  TInitiative,
  TMilestone,
  TPlanningProgress,
  TPlanningWorkItem,
  TRelease,
  TReleaseChangelog,
  TReleaseLabel,
  TReleaseTag,
} from "@plane/types";
import type { TInitiativeStoreService } from "@/store/initiative.store";
import type { TMilestoneStoreService } from "@/store/milestone.store";
import type { TReleaseStoreService } from "@/store/release.store";

/** Test data and fakes shared by the planning store and component tests. */

export const progress = (overrides: Partial<TPlanningProgress> = {}): TPlanningProgress => {
  const counts = { backlog: 0, unstarted: 0, started: 0, completed: 0, cancelled: 0, ...overrides };
  const total =
    overrides.total ?? counts.backlog + counts.unstarted + counts.started + counts.completed + counts.cancelled;
  return { ...counts, total };
};

export const makeRelease = (id: string, overrides: Partial<TRelease> = {}): TRelease => ({
  id,
  workspace: "ws",
  name: `Release ${id}`,
  description: { description_html: "<p></p>", description_json: {}, description_stripped: "" },
  status: "unreleased",
  release_date: null,
  target_date: null,
  lead: null,
  tag: null,
  is_latest: false,
  is_prerelease: false,
  label_ids: [],
  progress: progress(),
  external_source: null,
  external_id: null,
  created_at: "2026-12-01T10:00:00Z",
  updated_at: "2026-12-01T10:00:00Z",
  created_by: "me",
  updated_by: "me",
  ...overrides,
});

export const makeMilestone = (id: string, overrides: Partial<TMilestone> = {}): TMilestone => ({
  id,
  workspace: "ws",
  project: "p1",
  title: `Milestone ${id}`,
  target_date: null,
  progress: progress(),
  external_source: null,
  external_id: null,
  created_at: "2026-12-01T10:00:00Z",
  updated_at: "2026-12-01T10:00:00Z",
  created_by: "me",
  updated_by: "me",
  ...overrides,
});

export const makeInitiative = (id: string, overrides: Partial<TInitiative> = {}): TInitiative => ({
  id,
  workspace: "ws",
  name: `Initiative ${id}`,
  description: "",
  description_html: "<p></p>",
  description_stripped: "",
  start_date: null,
  end_date: null,
  logo_props: {},
  state: "DRAFT",
  lead: null,
  progress: progress(),
  created_at: "2026-12-01T10:00:00Z",
  updated_at: "2026-12-01T10:00:00Z",
  created_by: "me",
  updated_by: "me",
  ...overrides,
});

export const makePlanningWorkItem = (id: string, overrides: Partial<TPlanningWorkItem> = {}): TPlanningWorkItem => ({
  id,
  name: `Work item ${id}`,
  project_id: "p1",
  project_identifier: "NX",
  sequence_id: 7,
  state_id: "s1",
  state_name: "Todo",
  state_group: "unstarted",
  state_color: "#888888",
  priority: "none",
  ...overrides,
});

export const makeLabel = (id: string, overrides: Partial<TReleaseLabel> = {}): TReleaseLabel => ({
  id,
  workspace: "ws",
  name: `Label ${id}`,
  color: "#3f76ff",
  sort_order: 0,
  created_at: "2026-12-01T10:00:00Z",
  updated_at: "2026-12-01T10:00:00Z",
  ...overrides,
});

export const makeTag = (id: string, overrides: Partial<TReleaseTag> = {}): TReleaseTag => ({
  id,
  workspace: "ws",
  version: `1.0.${id}`,
  description: "",
  commit_hash: "",
  git_tag: "",
  created_at: "2026-12-01T10:00:00Z",
  updated_at: "2026-12-01T10:00:00Z",
  ...overrides,
});

export const makeChangelog = (releaseId: string, html = "<p></p>"): TReleaseChangelog => ({
  id: `cl-${releaseId}`,
  release: releaseId,
  changelog: { description_html: html, description_json: {}, description_stripped: "" },
  updated_at: "2026-12-01T10:00:00Z",
});

type TFake<S> = { [K in keyof S]: S[K] extends (...args: never[]) => unknown ? Mock<S[K]> : never };

export const fakeReleaseService = (overrides: Partial<TReleaseStoreService> = {}): TFake<TReleaseStoreService> =>
  ({
    list: vi.fn().mockResolvedValue([]),
    retrieve: vi.fn().mockImplementation(async (_slug: string, id: string) => makeRelease(id)),
    create: vi.fn(),
    update: vi.fn(),
    remove: vi.fn().mockResolvedValue(undefined),
    getChangelog: vi.fn().mockImplementation(async (_slug: string, id: string) => makeChangelog(id)),
    updateChangelog: vi.fn(),
    generateChangelog: vi.fn(),
    listWorkItems: vi.fn().mockResolvedValue([]),
    addWorkItems: vi.fn().mockResolvedValue(undefined),
    removeWorkItems: vi.fn().mockResolvedValue(undefined),
    attachLabels: vi.fn().mockResolvedValue(undefined),
    detachLabels: vi.fn().mockResolvedValue(undefined),
    listLabels: vi.fn().mockResolvedValue([]),
    createLabel: vi.fn(),
    updateLabel: vi.fn(),
    removeLabel: vi.fn().mockResolvedValue(undefined),
    listTags: vi.fn().mockResolvedValue([]),
    createTag: vi.fn(),
    updateTag: vi.fn(),
    removeTag: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  }) as TFake<TReleaseStoreService>;

export const fakeMilestoneService = (overrides: Partial<TMilestoneStoreService> = {}): TFake<TMilestoneStoreService> =>
  ({
    list: vi.fn().mockResolvedValue([]),
    retrieve: vi
      .fn()
      .mockImplementation(async (_slug: string, project: string, id: string) => makeMilestone(id, { project })),
    create: vi.fn(),
    update: vi.fn(),
    remove: vi.fn().mockResolvedValue(undefined),
    listWorkItems: vi.fn().mockResolvedValue([]),
    addWorkItems: vi.fn().mockResolvedValue(undefined),
    removeWorkItems: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  }) as TFake<TMilestoneStoreService>;

export const fakeInitiativeService = (
  overrides: Partial<TInitiativeStoreService> = {}
): TFake<TInitiativeStoreService> =>
  ({
    list: vi.fn().mockResolvedValue([]),
    retrieve: vi.fn().mockImplementation(async (_slug: string, id: string) => makeInitiative(id)),
    create: vi.fn(),
    update: vi.fn(),
    remove: vi.fn().mockResolvedValue(undefined),
    listProjects: vi.fn().mockResolvedValue([]),
    addProjects: vi.fn().mockResolvedValue(undefined),
    removeProjects: vi.fn().mockResolvedValue(undefined),
    listWorkItems: vi.fn().mockResolvedValue([]),
    addWorkItems: vi.fn().mockResolvedValue(undefined),
    removeWorkItems: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  }) as TFake<TInitiativeStoreService>;
