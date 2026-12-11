/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { observer } from "mobx-react";
import Link from "next/link";
// plane imports
import { Badge } from "@makeplane/propel/components/badge";
import { Button } from "@makeplane/propel/components/button";
import { Icon } from "@makeplane/propel/components/icon";
import { IconButton } from "@makeplane/propel/components/icon-button";
import { InputField } from "@makeplane/propel/components/input-field";
import { CloseOutline, PagesOutline, SearchOutline } from "@makeplane/propel/icons";
import { setToast } from "@plane/blocks/toast";
import { useTranslation } from "@plane/i18n";
import type { TPage, TWorkItemPageLink } from "@plane/types";
import { getPageName } from "@plane/utils";
// hooks
import { usePageCollection } from "@/hooks/store/use-page-collection";
// local imports
import { collectionErrorMessage, useCollectionAccess } from "./helpers";

type Props = {
  workspaceSlug: string;
  projectId: string;
  issueId: string;
};

/**
 * The pages linked to the work item, in the detail and peek sidebars: a project page opens in the editor; a workspace
 * page (made through the API or an agent; the web app has no editor for those) is shown by name. Project members and
 * admins link one of the project's pages and unlink any; guests see the list only. Only pages the user can open are
 * listed, as the API decides.
 */
export const WorkItemPagesPanel = observer(function WorkItemPagesPanel({ workspaceSlug, projectId, issueId }: Props) {
  const { t } = useTranslation();
  const { canWriteProject } = useCollectionAccess(workspaceSlug, projectId);
  const { workItemPagesMap, fetchWorkItemPages, fetchLinkablePages, linkWorkItemPage, unlinkWorkItemPage } =
    usePageCollection();
  const [loadFailed, setLoadFailed] = useState(false);
  const [isPicking, setIsPicking] = useState(false);
  const [candidates, setCandidates] = useState<TPage[] | null>(null);
  const [search, setSearch] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const links = workItemPagesMap[issueId];

  const load = useCallback(() => {
    setLoadFailed(false);
    fetchWorkItemPages(workspaceSlug, projectId, issueId).catch(() => setLoadFailed(true));
  }, [fetchWorkItemPages, workspaceSlug, projectId, issueId]);

  useEffect(() => {
    if (workspaceSlug && projectId && issueId) load();
  }, [load, workspaceSlug, projectId, issueId]);

  useEffect(() => {
    if (!isPicking) return;
    let stale = false;
    fetchLinkablePages(workspaceSlug, projectId)
      .then((pages) => {
        if (!stale) setCandidates(pages);
        return pages;
      })
      .catch(() => {
        if (!stale) setCandidates([]);
      });
    return () => {
      stale = true;
    };
  }, [isPicking, fetchLinkablePages, workspaceSlug, projectId]);

  const linkedPageIds = useMemo(() => new Set((links ?? []).map((link) => link.page.id)), [links]);
  const choices = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return (candidates ?? []).filter(
      (page) =>
        !!page.id && !linkedPageIds.has(page.id) && (!needle || getPageName(page.name).toLowerCase().includes(needle))
    );
  }, [candidates, linkedPageIds, search]);

  const closePicker = () => {
    setIsPicking(false);
    setSearch("");
    setCandidates(null);
  };

  const link = async (page: TPage) => {
    if (!page.id) return;
    setBusyId(page.id);
    try {
      await linkWorkItemPage(workspaceSlug, projectId, issueId, page.id);
      setToast({ type: "success", title: t("work_item_pages.linked", { name: getPageName(page.name) }) });
      closePicker();
    } catch (error) {
      setToast({ type: "error", title: t("work_item_pages.link_failed"), message: collectionErrorMessage(t, error) });
    } finally {
      setBusyId(null);
    }
  };

  const unlink = async (row: TWorkItemPageLink) => {
    setBusyId(row.id);
    try {
      await unlinkWorkItemPage(workspaceSlug, projectId, issueId, row.id);
      setToast({ type: "success", title: t("work_item_pages.unlinked", { name: getPageName(row.page.name) }) });
    } catch (error) {
      setToast({ type: "error", title: t("work_item_pages.unlink_failed"), message: collectionErrorMessage(t, error) });
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section className="flex flex-col gap-3" aria-label={t("work_item_pages.title")} data-testid="work-item-pages">
      <div className="flex items-center justify-between gap-2">
        <h5 className="text-body-sm-semibold text-primary">{t("work_item_pages.title")}</h5>
        {canWriteProject && !isPicking && (
          <Button
            variant="ghost"
            size="sm"
            stretch="auto"
            label={t("work_item_pages.add")}
            onClick={() => setIsPicking(true)}
          />
        )}
      </div>
      {loadFailed && <p className="text-caption-md-regular text-danger-primary">{t("work_item_pages.load_failed")}</p>}
      {links && links.length === 0 && !isPicking && (
        <p className="text-caption-md-regular text-tertiary">{t("work_item_pages.empty")}</p>
      )}
      {links && links.length > 0 && (
        <ul className="flex flex-col gap-1">
          {links.map((row) => (
            <li
              key={row.id}
              data-testid="work-item-page"
              className="flex items-center justify-between gap-2 rounded-md px-1 py-0.5 hover:bg-layer-1"
            >
              <span className="flex min-w-0 items-center gap-1.5">
                <PagesOutline className="size-3.5 shrink-0 text-tertiary" />
                {row.page.is_global ? (
                  <>
                    <span className="truncate text-body-xs-medium text-primary">{getPageName(row.page.name)}</span>
                    <Badge variant="grey" size="sm" label={t("work_item_pages.workspace_page")} />
                  </>
                ) : (
                  <Link
                    href={`/${workspaceSlug}/projects/${projectId}/pages/${row.page.id}`}
                    className="truncate text-body-xs-medium text-primary hover:underline"
                  >
                    {getPageName(row.page.name)}
                  </Link>
                )}
              </span>
              {canWriteProject && (
                <IconButton
                  variant="ghost"
                  size="sm"
                  icon={<Icon icon={CloseOutline} />}
                  aria-label={t("work_item_pages.unlink_aria", { name: getPageName(row.page.name) })}
                  disabled={busyId === row.id}
                  onClick={() => void unlink(row)}
                />
              )}
            </li>
          ))}
        </ul>
      )}
      {isPicking && (
        <div className="flex flex-col gap-2 rounded-md border border-subtle p-2">
          <InputField
            id={`work-item-page-search-${issueId}`}
            name="page-search"
            aria-label={t("work_item_pages.search_placeholder")}
            size="md"
            orientation="vertical"
            type="search"
            placeholder={t("work_item_pages.search_placeholder")}
            startIcon={<SearchOutline className="size-3.5" />}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          {candidates === null && <p className="px-1 text-caption-md-regular text-tertiary">{t("common.loading")}</p>}
          {candidates !== null && choices.length === 0 && (
            <p className="px-1 text-caption-md-regular text-tertiary">{t("work_item_pages.no_results")}</p>
          )}
          {choices.length > 0 && (
            <ul className="flex max-h-48 flex-col gap-0.5 overflow-y-auto" aria-label={t("work_item_pages.results")}>
              {choices.map((page) => (
                <li key={page.id}>
                  <button
                    type="button"
                    className="w-full truncate rounded-sm px-2 py-1 text-left text-body-xs-regular text-primary hover:bg-layer-1 disabled:opacity-60"
                    disabled={busyId !== null}
                    onClick={() => void link(page)}
                  >
                    {getPageName(page.name)}
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div>
            <Button variant="ghost" size="sm" stretch="auto" label={t("common.cancel")} onClick={closePicker} />
          </div>
        </div>
      )}
    </section>
  );
});
