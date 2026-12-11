/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useState } from "react";
import { observer } from "mobx-react";
// plane imports
import { Button } from "@makeplane/propel/components/button";
import { Icon } from "@makeplane/propel/components/icon";
import { SelectField } from "@makeplane/propel/components/select-field";
import { FolderOutline } from "@makeplane/propel/icons";
import { useTranslation } from "@plane/i18n";
// hooks
import { usePageCollection } from "@/hooks/store/use-page-collection";
// local imports
import { useCollectionAccess } from "./helpers";
import { ManageCollectionsDialog } from "./manage-collections-dialog";

type Props = {
  workspaceSlug: string;
  projectId: string;
};

const ALL = "__all__";

/**
 * In the project Pages list header: filter the list by collection, and open the collections manager. Loads the
 * workspace's collections and the project's filings. Hidden from workspace guests, who have no collections.
 */
export const PagesCollectionFilter = observer(function PagesCollectionFilter({ workspaceSlug, projectId }: Props) {
  const { t } = useTranslation();
  const { canUse } = useCollectionAccess(workspaceSlug, projectId);
  const { getCollections, getFilter, setFilter, fetchCollections, fetchProjectLinks } = usePageCollection();
  const [isManaging, setIsManaging] = useState(false);
  const collections = getCollections(workspaceSlug);
  const filter = getFilter(projectId);

  useEffect(() => {
    if (!canUse) return;
    fetchCollections(workspaceSlug).catch(() => undefined);
    fetchProjectLinks(workspaceSlug, projectId).catch(() => undefined);
  }, [canUse, fetchCollections, fetchProjectLinks, workspaceSlug, projectId]);

  // A filter on a collection that is gone (deleted, or no longer visible) is dropped.
  useEffect(() => {
    if (filter && collections && !collections.some((collection) => collection.id === filter))
      setFilter(projectId, null);
  }, [filter, collections, setFilter, projectId]);

  if (!canUse) return null;

  return (
    <div className="flex items-center gap-2">
      <div className="w-44">
        <SelectField<string>
          aria-label={t("page_collections.filter.label")}
          size="md"
          width="auto"
          options={[
            { value: ALL, label: t("page_collections.filter.all") },
            ...(collections ?? []).map((collection) => ({ value: collection.id, label: collection.name })),
          ]}
          value={filter ?? ALL}
          onValueChange={(value) => setFilter(projectId, !value || value === ALL ? null : value)}
        />
      </div>
      <Button
        variant="ghost"
        size="md"
        stretch="auto"
        icon={<Icon icon={FolderOutline} />}
        label={t("page_collections.manage.open")}
        onClick={() => setIsManaging(true)}
      />
      {isManaging && (
        <ManageCollectionsDialog
          workspaceSlug={workspaceSlug}
          projectId={projectId}
          onClose={() => setIsManaging(false)}
        />
      )}
    </div>
  );
});
