/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { Mock } from "vitest";
import { vi } from "vitest";
import type {
  TPage,
  TPageCollection,
  TPageCollectionLink,
  TPageCollectionMember,
  TWorkItemPageLink,
} from "@plane/types";
import type { TPageCollectionStoreService, TProjectPageLister } from "@/store/page-collection.store";

/** Test data and fakes shared by the page collection store and component tests. */

export const makeCollection = (id: string, overrides: Partial<TPageCollection> = {}): TPageCollection => ({
  id,
  name: `Collection ${id}`,
  owned_by_id: "u1",
  access: 0,
  current_user_access: 2,
  has_pages: false,
  is_default: false,
  is_global: true,
  logo_props: {},
  sort_order: 65535,
  workspace: "ws",
  created_at: "2026-12-01T10:00:00Z",
  updated_at: "2026-12-01T10:00:00Z",
  created_by: "u1",
  updated_by: "u1",
  ...overrides,
});

export const makeLink = (id: string, page: string, collection: string): TPageCollectionLink => ({
  id,
  page,
  collection,
  workspace: "ws",
  sort_order: 65535,
  created_at: "2026-12-01T10:00:00Z",
  updated_at: "2026-12-01T10:00:00Z",
  created_by: "u1",
  updated_by: "u1",
});

export const makeMember = (
  id: string,
  member: string,
  access: 0 | 1 | 2 = 0,
  collection = "c1"
): TPageCollectionMember => ({
  id,
  collection,
  member,
  access,
  workspace: "ws",
  created_at: "2026-12-01T10:00:00Z",
  updated_at: "2026-12-01T10:00:00Z",
  created_by: "u1",
  updated_by: "u1",
});

export const makePageLink = (id: string, pageId: string, overrides: Partial<TWorkItemPageLink["page"]> = {}) =>
  ({
    id,
    page: {
      id: pageId,
      name: `Page ${pageId}`,
      created_at: "2026-12-01T10:00:00Z",
      updated_at: "2026-12-01T10:00:00Z",
      created_by: "u1",
      is_global: false,
      logo_props: {},
      access: 0,
      ...overrides,
    },
    issue: "w1",
    project: "p1",
    workspace: "ws",
    created_at: "2026-12-01T10:00:00Z",
    updated_at: "2026-12-01T10:00:00Z",
    created_by: "u1",
    updated_by: "u1",
  }) satisfies TWorkItemPageLink;

export const makePage = (id: string, name: string, overrides: Partial<TPage> = {}) =>
  ({ id, name, archived_at: null, ...overrides }) as TPage;

export type TFakeCollectionService = {
  [K in keyof TPageCollectionStoreService]: Mock<TPageCollectionStoreService[K]>;
};

export const fakeCollectionService = (overrides: Partial<TPageCollectionStoreService> = {}): TFakeCollectionService =>
  ({
    list: vi.fn().mockResolvedValue([]),
    create: vi.fn(),
    update: vi.fn(),
    remove: vi.fn().mockResolvedValue(undefined),
    listMembers: vi.fn().mockResolvedValue([]),
    addMember: vi.fn(),
    updateMember: vi.fn(),
    removeMember: vi.fn().mockResolvedValue(undefined),
    listProjectLinks: vi.fn().mockResolvedValue([]),
    searchProjectPages: vi.fn().mockResolvedValue([]),
    addPages: vi.fn().mockResolvedValue([]),
    movePage: vi.fn(),
    removePage: vi.fn().mockResolvedValue(undefined),
    listWorkItemPages: vi.fn().mockResolvedValue([]),
    linkWorkItemPage: vi.fn(),
    unlinkWorkItemPage: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  }) as TFakeCollectionService;

export const fakePageLister = (pages: TPage[] = []): TProjectPageLister & { fetchAll: Mock } => ({
  fetchAll: vi.fn().mockResolvedValue(pages),
});
