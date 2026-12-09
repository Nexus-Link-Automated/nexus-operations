/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

/** 0 public (every workspace member sees it), 1 private (its members only). Fixed when it is created. */
export type TPageCollectionAccess = 0 | 1;

/** A member's level in a collection: 0 view, 1 comment, 2 edit. */
export type TPageCollectionMemberAccess = 0 | 1 | 2;

/** A collection of pages (plane.nexus Collection, plane-sdk `Collection`). */
export type TPageCollection = {
  id: string;
  name: string;
  owned_by_id: string;
  access: TPageCollectionAccess;
  /** The caller's own level; edit for a public collection's every member. */
  current_user_access: TPageCollectionMemberAccess | null;
  has_pages: boolean;
  is_default: boolean;
  is_global: boolean;
  logo_props: Record<string, unknown>;
  sort_order: number;
  workspace: string;
  created_at: string;
  updated_at: string;
  created_by: string | null;
  updated_by: string | null;
};

export type TPageCollectionPayload = {
  name?: string;
  /** Only on create. */
  access?: TPageCollectionAccess;
};

export type TPageCollectionMember = {
  id: string;
  collection: string;
  member: string;
  access: TPageCollectionMemberAccess;
  workspace: string;
  created_at: string;
  updated_at: string;
  created_by: string | null;
  updated_by: string | null;
};

/** A page filed in a collection (plane-sdk `CollectionPage`). `id` is the filing, not the page. */
export type TPageCollectionLink = {
  id: string;
  collection: string;
  page: string;
  workspace: string;
  sort_order: number;
  created_at: string;
  updated_at: string;
  created_by: string | null;
  updated_by: string | null;
};

/** A page that can be filed (`pages-search/`). */
export type TPageCollectionSearchResult = {
  id: string;
  name: string;
  logo_props: Record<string, unknown>;
};

/** A page linked to a work item (plane.nexus WorkItemPage). `id` is the link, not the page. */
export type TWorkItemPageLink = {
  id: string;
  page: {
    id: string;
    name: string;
    created_at: string;
    updated_at: string;
    created_by: string | null;
    /** A workspace page rather than a project page. */
    is_global: boolean;
    logo_props: Record<string, unknown>;
    access: number;
  };
  issue: string;
  project: string;
  workspace: string;
  created_at: string;
  updated_at: string;
  created_by: string | null;
  updated_by: string | null;
};
