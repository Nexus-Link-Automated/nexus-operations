/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { action, makeObservable, observable, runInAction } from "mobx";
import { PageCollectionService } from "@plane/services";
import type {
  TPage,
  TPageCollection,
  TPageCollectionLink,
  TPageCollectionMember,
  TPageCollectionMemberAccess,
  TPageCollectionPayload,
  TPageCollectionSearchResult,
  TWorkItemPageLink,
} from "@plane/types";

/** Lists a project's pages for the link picker: the app's own `ProjectPageService` (lazily), a fake in tests. */
export type TProjectPageLister = { fetchAll: (workspaceSlug: string, projectId: string) => Promise<TPage[]> };

const appPageLister: TProjectPageLister = {
  fetchAll: async (workspaceSlug, projectId) => {
    const { ProjectPageService } = await import("@/services/page/project-page.service");
    return new ProjectPageService().fetchAll(workspaceSlug, projectId);
  },
};

/** The REST calls the store makes. `PageCollectionService` in the app; a fake in tests. */
export type TPageCollectionStoreService = Pick<
  PageCollectionService,
  | "list"
  | "create"
  | "update"
  | "remove"
  | "listMembers"
  | "addMember"
  | "updateMember"
  | "removeMember"
  | "listProjectLinks"
  | "searchProjectPages"
  | "addPages"
  | "movePage"
  | "removePage"
  | "listWorkItemPages"
  | "linkWorkItemPage"
  | "unlinkWorkItemPage"
>;

export interface IPageCollectionStore {
  /** Workspace slug → the collections the user can see, in order. */
  collectionsMap: Record<string, TPageCollection[]>;
  /** Project id → which collection each of its pages is filed in. */
  projectLinksMap: Record<string, TPageCollectionLink[]>;
  /** Collection id → its members. */
  membersMap: Record<string, TPageCollectionMember[]>;
  /** Project id → the collection the project's Pages list is filtered by. */
  filterMap: Record<string, string | null>;
  /** Work item id → the pages linked to it. */
  workItemPagesMap: Record<string, TWorkItemPageLink[]>;

  getCollections: (workspaceSlug: string | null | undefined) => TPageCollection[] | undefined;
  getCollection: (workspaceSlug: string, collectionId: string | null | undefined) => TPageCollection | undefined;
  /** The filing of a page in the project, if it is filed in a collection the user can see. */
  getPageLink: (projectId: string, pageId: string) => TPageCollectionLink | undefined;
  getFilter: (projectId: string | null | undefined) => string | null;
  setFilter: (projectId: string, collectionId: string | null) => void;
  /** `pageIds` narrowed to the project's filter; all of them while no filter is set or its filings are unknown. */
  filterPageIds: (projectId: string, pageIds: string[]) => string[];

  fetchCollections: (workspaceSlug: string) => Promise<TPageCollection[]>;
  createCollection: (workspaceSlug: string, data: TPageCollectionPayload) => Promise<TPageCollection>;
  renameCollection: (workspaceSlug: string, collectionId: string, name: string) => Promise<TPageCollection>;
  /** Deletes a collection; its filings go, and any project filtered by it is unfiltered. */
  removeCollection: (workspaceSlug: string, collectionId: string, archivePages: boolean) => Promise<void>;

  fetchMembers: (workspaceSlug: string, collectionId: string) => Promise<TPageCollectionMember[]>;
  addMember: (
    workspaceSlug: string,
    collectionId: string,
    memberId: string,
    access: TPageCollectionMemberAccess
  ) => Promise<TPageCollectionMember>;
  updateMember: (
    workspaceSlug: string,
    collectionId: string,
    collectionMemberId: string,
    access: TPageCollectionMemberAccess
  ) => Promise<TPageCollectionMember>;
  removeMember: (workspaceSlug: string, collectionId: string, collectionMemberId: string) => Promise<void>;

  fetchProjectLinks: (workspaceSlug: string, projectId: string) => Promise<TPageCollectionLink[]>;
  searchProjectPages: (
    workspaceSlug: string,
    collectionId: string,
    projectId: string,
    search?: string
  ) => Promise<TPageCollectionSearchResult[]>;
  /**
   * Files a project page in `collectionId`, moving it when it is filed elsewhere; `null` takes it out of its
   * collection. Sub-pages follow their page, so the project's filings are reloaded afterwards.
   */
  setPageCollection: (
    workspaceSlug: string,
    projectId: string,
    pageId: string,
    collectionId: string | null
  ) => Promise<void>;

  fetchWorkItemPages: (workspaceSlug: string, projectId: string, workItemId: string) => Promise<TWorkItemPageLink[]>;
  linkWorkItemPage: (
    workspaceSlug: string,
    projectId: string,
    workItemId: string,
    pageId: string
  ) => Promise<TWorkItemPageLink>;
  unlinkWorkItemPage: (workspaceSlug: string, projectId: string, workItemId: string, linkId: string) => Promise<void>;
  /** The project's pages a work item can be linked to (not archived), by name; nothing is stored. */
  fetchLinkablePages: (workspaceSlug: string, projectId: string) => Promise<TPage[]>;
}

export class PageCollectionStore implements IPageCollectionStore {
  collectionsMap: Record<string, TPageCollection[]> = {};
  projectLinksMap: Record<string, TPageCollectionLink[]> = {};
  membersMap: Record<string, TPageCollectionMember[]> = {};
  filterMap: Record<string, string | null> = {};
  workItemPagesMap: Record<string, TWorkItemPageLink[]> = {};

  private service: TPageCollectionStoreService;
  private pageLister: TProjectPageLister;

  constructor({
    service,
    pageLister,
  }: { service?: TPageCollectionStoreService; pageLister?: TProjectPageLister } = {}) {
    makeObservable(this, {
      collectionsMap: observable,
      projectLinksMap: observable,
      membersMap: observable,
      filterMap: observable,
      workItemPagesMap: observable,
      setFilter: action,
      fetchCollections: action,
      createCollection: action,
      renameCollection: action,
      removeCollection: action,
      fetchMembers: action,
      addMember: action,
      updateMember: action,
      removeMember: action,
      fetchProjectLinks: action,
      setPageCollection: action,
      fetchWorkItemPages: action,
      linkWorkItemPage: action,
      unlinkWorkItemPage: action,
    });
    this.service = service ?? new PageCollectionService();
    this.pageLister = pageLister ?? appPageLister;
  }

  getCollections = (workspaceSlug: string | null | undefined) =>
    workspaceSlug ? this.collectionsMap[workspaceSlug] : undefined;

  getCollection = (workspaceSlug: string, collectionId: string | null | undefined) =>
    collectionId ? this.collectionsMap[workspaceSlug]?.find((collection) => collection.id === collectionId) : undefined;

  getPageLink = (projectId: string, pageId: string) =>
    this.projectLinksMap[projectId]?.find((link) => link.page === pageId);

  getFilter = (projectId: string | null | undefined) => (projectId ? (this.filterMap[projectId] ?? null) : null);

  setFilter = (projectId: string, collectionId: string | null) => {
    this.filterMap[projectId] = collectionId;
  };

  filterPageIds = (projectId: string, pageIds: string[]) => {
    const collectionId = this.getFilter(projectId);
    const links = this.projectLinksMap[projectId];
    if (!collectionId || !links) return pageIds;
    const filed = new Set(links.filter((link) => link.collection === collectionId).map((link) => link.page));
    return pageIds.filter((pageId) => filed.has(pageId));
  };

  fetchCollections = async (workspaceSlug: string) => {
    const collections = await this.service.list(workspaceSlug);
    runInAction(() => {
      this.collectionsMap[workspaceSlug] = collections;
    });
    return collections;
  };

  createCollection = async (workspaceSlug: string, data: TPageCollectionPayload) => {
    const collection = await this.service.create(workspaceSlug, data);
    runInAction(() => {
      this.collectionsMap[workspaceSlug] = [...(this.collectionsMap[workspaceSlug] ?? []), collection];
    });
    return collection;
  };

  renameCollection = async (workspaceSlug: string, collectionId: string, name: string) => {
    const collection = await this.service.update(workspaceSlug, collectionId, { name });
    runInAction(() => {
      this.collectionsMap[workspaceSlug] = (this.collectionsMap[workspaceSlug] ?? []).map((existing) =>
        existing.id === collectionId ? collection : existing
      );
    });
    return collection;
  };

  removeCollection = async (workspaceSlug: string, collectionId: string, archivePages: boolean) => {
    await this.service.remove(workspaceSlug, collectionId, archivePages);
    runInAction(() => {
      this.collectionsMap[workspaceSlug] = (this.collectionsMap[workspaceSlug] ?? []).filter(
        (existing) => existing.id !== collectionId
      );
      delete this.membersMap[collectionId];
      for (const projectId of Object.keys(this.projectLinksMap)) {
        this.projectLinksMap[projectId] = this.projectLinksMap[projectId].filter(
          (link) => link.collection !== collectionId
        );
      }
      for (const projectId of Object.keys(this.filterMap)) {
        if (this.filterMap[projectId] === collectionId) this.filterMap[projectId] = null;
      }
    });
  };

  fetchMembers = async (workspaceSlug: string, collectionId: string) => {
    const members = await this.service.listMembers(workspaceSlug, collectionId);
    runInAction(() => {
      this.membersMap[collectionId] = members;
    });
    return members;
  };

  addMember = async (
    workspaceSlug: string,
    collectionId: string,
    memberId: string,
    access: TPageCollectionMemberAccess
  ) => {
    const member = await this.service.addMember(workspaceSlug, collectionId, memberId, access);
    runInAction(() => {
      this.membersMap[collectionId] = [...(this.membersMap[collectionId] ?? []), member];
    });
    return member;
  };

  updateMember = async (
    workspaceSlug: string,
    collectionId: string,
    collectionMemberId: string,
    access: TPageCollectionMemberAccess
  ) => {
    const member = await this.service.updateMember(workspaceSlug, collectionId, collectionMemberId, access);
    runInAction(() => {
      this.membersMap[collectionId] = (this.membersMap[collectionId] ?? []).map((existing) =>
        existing.id === collectionMemberId ? member : existing
      );
    });
    return member;
  };

  removeMember = async (workspaceSlug: string, collectionId: string, collectionMemberId: string) => {
    await this.service.removeMember(workspaceSlug, collectionId, collectionMemberId);
    runInAction(() => {
      this.membersMap[collectionId] = (this.membersMap[collectionId] ?? []).filter(
        (existing) => existing.id !== collectionMemberId
      );
    });
  };

  fetchProjectLinks = async (workspaceSlug: string, projectId: string) => {
    const links = await this.service.listProjectLinks(workspaceSlug, projectId);
    runInAction(() => {
      this.projectLinksMap[projectId] = links;
    });
    return links;
  };

  searchProjectPages = (workspaceSlug: string, collectionId: string, projectId: string, search = "") =>
    this.service.searchProjectPages(workspaceSlug, collectionId, projectId, search);

  setPageCollection = async (workspaceSlug: string, projectId: string, pageId: string, collectionId: string | null) => {
    const current = this.getPageLink(projectId, pageId);
    if (current?.collection === collectionId || (!current && !collectionId)) return;
    if (!collectionId) {
      if (current) await this.service.removePage(workspaceSlug, current.collection, current.id);
    } else if (current) {
      await this.service.movePage(workspaceSlug, current.collection, current.id, collectionId);
    } else {
      await this.service.addPages(workspaceSlug, collectionId, [pageId]);
    }
    await this.fetchProjectLinks(workspaceSlug, projectId);
  };

  fetchWorkItemPages = async (workspaceSlug: string, projectId: string, workItemId: string) => {
    const links = await this.service.listWorkItemPages(workspaceSlug, projectId, workItemId);
    runInAction(() => {
      this.workItemPagesMap[workItemId] = links;
    });
    return links;
  };

  linkWorkItemPage = async (workspaceSlug: string, projectId: string, workItemId: string, pageId: string) => {
    const link = await this.service.linkWorkItemPage(workspaceSlug, projectId, workItemId, pageId);
    runInAction(() => {
      const links = this.workItemPagesMap[workItemId] ?? [];
      this.workItemPagesMap[workItemId] = links.some((existing) => existing.id === link.id) ? links : [link, ...links];
    });
    return link;
  };

  unlinkWorkItemPage = async (workspaceSlug: string, projectId: string, workItemId: string, linkId: string) => {
    await this.service.unlinkWorkItemPage(workspaceSlug, projectId, workItemId, linkId);
    runInAction(() => {
      this.workItemPagesMap[workItemId] = (this.workItemPagesMap[workItemId] ?? []).filter(
        (existing) => existing.id !== linkId
      );
    });
  };

  fetchLinkablePages = async (workspaceSlug: string, projectId: string) => {
    const pages = await this.pageLister.fetchAll(workspaceSlug, projectId);
    const live = (pages ?? []).filter((page) => !!page.id && !page.archived_at);
    // oxlint-disable-next-line unicorn/no-array-sort -- sorts a fresh copy; the web app's TS lib (ES2022) has no toSorted
    return live.sort((a, b) => (a.name ?? "").localeCompare(b.name ?? ""));
  };
}
