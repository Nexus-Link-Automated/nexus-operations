/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import Link from "next/link";
import { ChatOutline, LockOutline, PagesOutline, WorkItemsOutline } from "@makeplane/propel/icons";
import { useTranslation } from "@plane/i18n";
import type { TWorkspaceSearchResult } from "@plane/types";
import { renderFormattedDate } from "@plane/utils";
// local imports
import { SearchHighlight } from "./highlight";

const ICONS = { work_item: WorkItemsOutline, page: PagesOutline, message: ChatOutline } as const;

/** Where a result lives: its work item identifier and state, its project, or its channel. */
function ResultMeta({ result }: { result: TWorkspaceSearchResult }) {
  const { t } = useTranslation();
  const parts: string[] = [];
  if (result.work_item) {
    parts.push(result.work_item.identifier);
    if (result.work_item.state) parts.push(result.work_item.state.name);
  } else if (result.project) {
    parts.push(result.project.identifier);
  }
  if (result.message) {
    parts.push(result.message.channel_name ? `#${result.message.channel_name}` : t("workspace_search.direct_message"));
    if (result.message.sender) parts.push(result.message.sender.display_name);
  }
  if (result.matched_in === "comment") parts.push(t("workspace_search.matched_in.comment"));
  const date = renderFormattedDate(result.updated_at);
  if (date) parts.push(date);
  return <p className="truncate text-caption-md-regular text-tertiary">{parts.join(" · ")}</p>;
}

export function WorkspaceSearchResultItem({ result }: { result: TWorkspaceSearchResult }) {
  const { t } = useTranslation();
  const Icon = ICONS[result.type];
  const title =
    result.type === "message"
      ? [{ text: result.message?.channel_name || t("workspace_search.direct_message"), match: false }]
      : result.title_highlight;
  const archived = result.work_item?.archived || result.page?.archived;
  const body = (
    <div className="flex gap-3 px-4 py-3">
      <Icon className="mt-0.5 size-4 flex-shrink-0 text-tertiary" aria-hidden />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex min-w-0 items-center gap-2">
          <SearchHighlight as="span" segments={title} className="truncate text-body-sm-medium text-primary" />
          {result.page?.access === "private" && (
            <LockOutline className="size-3 flex-shrink-0 text-tertiary" aria-label={t("workspace_search.private")} />
          )}
          {archived && (
            <span className="flex-shrink-0 text-caption-sm-regular text-tertiary">
              {t("workspace_search.archived")}
            </span>
          )}
        </div>
        <ResultMeta result={result} />
        {result.snippet.length > 0 && (
          <SearchHighlight segments={result.snippet} className="line-clamp-2 text-body-sm-regular text-secondary" />
        )}
      </div>
    </div>
  );
  if (!result.url) return body;
  return (
    <Link
      href={result.url}
      data-testid="workspace-search-result"
      className="block hover:bg-layer-transparent-hover focus-visible:bg-layer-transparent-hover"
    >
      {body}
    </Link>
  );
}
