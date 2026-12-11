/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useState } from "react";
import { observer } from "mobx-react";
// plane imports
import { Icon } from "@makeplane/propel/components/icon";
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "@makeplane/propel/components/menu";
import { FolderOutline, LockOutline } from "@makeplane/propel/icons";
import { setToast } from "@plane/blocks/toast";
import { useTranslation } from "@plane/i18n";
// hooks
import { usePageCollection } from "@/hooks/store/use-page-collection";
// local imports
import { canEditCollection, collectionErrorMessage, useCollectionAccess } from "./helpers";

type Props = {
  workspaceSlug: string;
  projectId: string;
  pageId: string;
};

/**
 * The collection a project page is filed in, on its row in the Pages list. Project members and admins move it to
 * another collection they can edit, or out of its collection, when they can edit the one it is in; everyone else sees
 * the collection's name only. Nothing shows to workspace guests, who have no collections.
 */
export const PageCollectionPicker = observer(function PageCollectionPicker({
  workspaceSlug,
  projectId,
  pageId,
}: Props) {
  const { t } = useTranslation();
  const { canUse, canWriteProject } = useCollectionAccess(workspaceSlug, projectId);
  const { getCollections, getCollection, getPageLink, setPageCollection } = usePageCollection();
  const [isSaving, setIsSaving] = useState(false);
  if (!canUse) return null;

  const link = getPageLink(projectId, pageId);
  const current = link ? getCollection(workspaceSlug, link.collection) : undefined;
  const editable = (getCollections(workspaceSlug) ?? []).filter(canEditCollection);
  const canChange = canWriteProject && (!current || canEditCollection(current)) && editable.length > 0;
  const label = current?.name ?? t("page_collections.picker.none");

  const move = async (collectionId: string | null) => {
    setIsSaving(true);
    try {
      await setPageCollection(workspaceSlug, projectId, pageId, collectionId);
      const target = collectionId ? getCollection(workspaceSlug, collectionId)?.name : undefined;
      setToast({
        type: "success",
        title: target ? t("page_collections.picker.moved", { name: target }) : t("page_collections.picker.removed"),
      });
    } catch (error) {
      setToast({
        type: "error",
        title: t("page_collections.picker.failed"),
        message: collectionErrorMessage(t, error),
      });
    } finally {
      setIsSaving(false);
    }
  };

  const badge = (
    <span
      className="flex max-w-36 items-center gap-1 truncate rounded-sm px-1.5 py-0.5 text-caption-md-regular text-secondary"
      data-testid="page-collection-badge"
    >
      <FolderOutline className="size-3.5 shrink-0" />
      <span className="truncate">{label}</span>
      {current?.access === 1 && <LockOutline className="size-3 shrink-0" />}
    </span>
  );

  if (!canChange) return current ? badge : null;

  return (
    <Menu>
      <MenuTrigger
        render={
          <button
            type="button"
            className="rounded-sm hover:bg-layer-1 disabled:opacity-60"
            aria-label={t("page_collections.picker.aria", { name: label })}
            disabled={isSaving}
          />
        }
      >
        {badge}
      </MenuTrigger>
      <MenuContent side="bottom" align="end">
        {editable.map((collection) => (
          <MenuItem
            key={collection.id}
            label={collection.name}
            icon={<Icon icon={collection.access === 1 ? LockOutline : FolderOutline} />}
            selected={collection.id === current?.id}
            onClick={() => void move(collection.id)}
          />
        ))}
        {current && (
          <>
            <MenuSeparator />
            <MenuItem label={t("page_collections.picker.remove")} selected={false} onClick={() => void move(null)} />
          </>
        )}
      </MenuContent>
    </Menu>
  );
});
