/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { observer } from "mobx-react";
import { useParams } from "next/navigation";
import { useTranslation } from "@plane/i18n";
// types
import type { TPageNavigationTabs } from "@plane/types";
// components
import { ListLayout } from "@/components/core/list";
// plane web hooks
import type { EPageStoreType } from "@/hooks/store";
import { usePageStore } from "@/hooks/store";
import { usePageCollection } from "@/hooks/store/use-page-collection";
// local imports
import { PageListBlock } from "./block";

type TPagesListRoot = {
  pageType: TPageNavigationTabs;
  storeType: EPageStoreType;
};

export const PagesListRoot = observer(function PagesListRoot(props: TPagesListRoot) {
  const { pageType, storeType } = props;
  // store hooks
  const { getCurrentProjectFilteredPageIdsByTab } = usePageStore(storeType);
  const { filterPageIds, getFilter } = usePageCollection();
  const { projectId } = useParams();
  const { t } = useTranslation();
  // derived values
  const allPageIds = getCurrentProjectFilteredPageIdsByTab(pageType);
  // narrowed to the collection picked in the header, if any
  const filteredPageIds = allPageIds && projectId ? filterPageIds(projectId.toString(), allPageIds) : allPageIds;

  if (!filteredPageIds) return <></>;
  if (filteredPageIds.length === 0 && projectId && getFilter(projectId.toString()))
    return (
      <p className="px-page-x py-6 text-body-sm-regular text-tertiary" data-testid="pages-collection-empty">
        {t("page_collections.filter.empty")}
      </p>
    );
  return (
    <ListLayout>
      {filteredPageIds.map((pageId) => (
        <PageListBlock key={pageId} pageId={pageId} storeType={storeType} />
      ))}
    </ListLayout>
  );
});
