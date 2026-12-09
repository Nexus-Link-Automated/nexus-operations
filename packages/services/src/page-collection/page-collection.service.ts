/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { API_BASE_URL } from "@plane/constants";
import type {
  TPageCollection,
  TPageCollectionLink,
  TPageCollectionMember,
  TPageCollectionMemberAccess,
  TPageCollectionPayload,
  TPageCollectionSearchResult,
  TWorkItemPageLink,
} from "@plane/types";
import { APIService } from "../api.service";

/** A refused or failed collection or page link request. `code` is the API's refusal code when it sent one. */
export class PageCollectionServiceError extends Error {
  readonly status: number;
  readonly code: string | null;
  readonly data: unknown;

  constructor(status: number, data: unknown) {
    const body = (data as { error?: unknown; detail?: unknown; code?: unknown } | undefined) ?? {};
    const message = typeof body.error === "string" ? body.error : typeof body.detail === "string" ? body.detail : "";
    super(message || `Page collection request failed (${status || "network error"})`);
    this.name = "PageCollectionServiceError";
    this.status = status;
    this.code = typeof body.code === "string" ? body.code : null;
    this.data = data;
  }
}

const toCollectionError = (error: unknown): PageCollectionServiceError => {
  const response = (error as { response?: { status?: number; data?: unknown } } | undefined)?.response;
  return new PageCollectionServiceError(response?.status ?? 0, response?.data);
};

type TPaginated<T> = { results: T[]; next_page_results?: boolean };

/** The API's largest page; a work item's page links are read page by page at this size. */
const PAGE_SIZE = 100;

/**
 * Page collections (their members and the pages filed in them) and the pages linked to work items, through the web
 * app's session routes (the same paths as `/api/v1/`). Collections are for workspace members and admins; a project
 * page is filed by a member of its project. Every failure is thrown as a `PageCollectionServiceError`.
 */
export class PageCollectionService extends APIService {
  constructor(BASE_URL?: string) {
    super(BASE_URL || API_BASE_URL);
  }

  private collectionsPath(workspaceSlug: string) {
    return `/api/workspaces/${workspaceSlug}/collections/`;
  }

  private collectionPath(workspaceSlug: string, collectionId: string) {
    return `${this.collectionsPath(workspaceSlug)}${collectionId}/`;
  }

  private workItemPagesPath(workspaceSlug: string, projectId: string, workItemId: string) {
    return `/api/workspaces/${workspaceSlug}/projects/${projectId}/work-items/${workItemId}/pages/`;
  }

  private async call<T>(request: Promise<{ data?: unknown } | undefined>): Promise<T> {
    try {
      const response = await request;
      return response?.data as T;
    } catch (error) {
      throw toCollectionError(error);
    }
  }

  // ------------------------------------------------------------------ collections

  /** The collections the caller can see, in order. */
  async list(workspaceSlug: string): Promise<TPageCollection[]> {
    return (await this.call<TPageCollection[]>(this.get(this.collectionsPath(workspaceSlug)))) ?? [];
  }

  async create(workspaceSlug: string, data: TPageCollectionPayload): Promise<TPageCollection> {
    return this.call(this.post(this.collectionsPath(workspaceSlug), data));
  }

  /** Renames a collection; its access is fixed at creation. */
  async update(workspaceSlug: string, collectionId: string, data: { name: string }): Promise<TPageCollection> {
    return this.call(this.patch(this.collectionPath(workspaceSlug, collectionId), data));
  }

  /** Deletes a collection. Its pages stay; `archivePages` archives them too (a private collection's workspace
   * pages are archived regardless). */
  async remove(workspaceSlug: string, collectionId: string, archivePages: boolean): Promise<void> {
    await this.call(
      this.delete(this.collectionPath(workspaceSlug, collectionId), undefined, {
        params: { archive_pages: archivePages ? "true" : "false" },
      })
    );
  }

  // ------------------------------------------------------------------ members

  async listMembers(workspaceSlug: string, collectionId: string): Promise<TPageCollectionMember[]> {
    return (
      (await this.call<TPageCollectionMember[]>(
        this.get(`${this.collectionPath(workspaceSlug, collectionId)}members/`)
      )) ?? []
    );
  }

  async addMember(
    workspaceSlug: string,
    collectionId: string,
    memberId: string,
    access: TPageCollectionMemberAccess
  ): Promise<TPageCollectionMember> {
    return this.call(
      this.post(`${this.collectionPath(workspaceSlug, collectionId)}members/`, { member: memberId, access })
    );
  }

  async updateMember(
    workspaceSlug: string,
    collectionId: string,
    collectionMemberId: string,
    access: TPageCollectionMemberAccess
  ): Promise<TPageCollectionMember> {
    return this.call(
      this.patch(`${this.collectionPath(workspaceSlug, collectionId)}members/${collectionMemberId}/`, { access })
    );
  }

  async removeMember(workspaceSlug: string, collectionId: string, collectionMemberId: string): Promise<void> {
    await this.call(this.delete(`${this.collectionPath(workspaceSlug, collectionId)}members/${collectionMemberId}/`));
  }

  // ------------------------------------------------------------------ filed pages

  /** Which collection each of the project's pages is filed in (the pages and collections the caller can see). */
  async listProjectLinks(workspaceSlug: string, projectId: string): Promise<TPageCollectionLink[]> {
    return (
      (await this.call<TPageCollectionLink[]>(
        this.get(`/api/workspaces/${workspaceSlug}/projects/${projectId}/page-collections/`)
      )) ?? []
    );
  }

  /** The project's pages filed nowhere yet, by name. */
  async searchProjectPages(
    workspaceSlug: string,
    collectionId: string,
    projectId: string,
    search = ""
  ): Promise<TPageCollectionSearchResult[]> {
    const params: Record<string, string> = { project_id: projectId };
    if (search.trim()) params.search = search.trim();
    return (
      (await this.call<TPageCollectionSearchResult[]>(
        this.get(`${this.collectionPath(workspaceSlug, collectionId)}pages-search/`, { params })
      )) ?? []
    );
  }

  /** Files pages (and their sub-pages) in a collection. */
  async addPages(workspaceSlug: string, collectionId: string, pageIds: string[]): Promise<TPageCollectionLink[]> {
    return this.call(this.post(`${this.collectionPath(workspaceSlug, collectionId)}pages/`, { page_ids: pageIds }));
  }

  /** Moves a filed page (and its sub-pages) to another collection. */
  async movePage(
    workspaceSlug: string,
    collectionId: string,
    linkId: string,
    targetCollectionId: string
  ): Promise<TPageCollectionLink> {
    return this.call(
      this.patch(`${this.collectionPath(workspaceSlug, collectionId)}pages/${linkId}/`, {
        collection: targetCollectionId,
      })
    );
  }

  /** Takes a page (and its sub-pages) out of a collection; the page itself is kept. */
  async removePage(workspaceSlug: string, collectionId: string, linkId: string): Promise<void> {
    await this.call(this.delete(`${this.collectionPath(workspaceSlug, collectionId)}pages/${linkId}/`));
  }

  // ------------------------------------------------------------------ work item ↔ page links

  /** Every page linked to the work item that the caller can see, newest link first. */
  async listWorkItemPages(workspaceSlug: string, projectId: string, workItemId: string): Promise<TWorkItemPageLink[]> {
    const url = this.workItemPagesPath(workspaceSlug, projectId, workItemId);
    const rows: TWorkItemPageLink[] = [];
    for (let page = 0; ; page++) {
      // oxlint-disable-next-line no-await-in-loop -- each page says whether there is a next one
      const data = await this.call<TPaginated<TWorkItemPageLink>>(
        this.get(url, { params: { per_page: PAGE_SIZE, cursor: `${PAGE_SIZE}:${page}:0` } })
      );
      rows.push(...(data?.results ?? []));
      if (!data?.next_page_results) return rows;
    }
  }

  async linkWorkItemPage(
    workspaceSlug: string,
    projectId: string,
    workItemId: string,
    pageId: string
  ): Promise<TWorkItemPageLink> {
    return this.call(this.post(this.workItemPagesPath(workspaceSlug, projectId, workItemId), { page_id: pageId }));
  }

  async unlinkWorkItemPage(
    workspaceSlug: string,
    projectId: string,
    workItemId: string,
    linkId: string
  ): Promise<void> {
    await this.call(this.delete(`${this.workItemPagesPath(workspaceSlug, projectId, workItemId)}${linkId}/`));
  }
}
