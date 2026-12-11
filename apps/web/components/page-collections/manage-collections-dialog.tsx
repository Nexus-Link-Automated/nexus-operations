/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useMemo, useState } from "react";
import { observer } from "mobx-react";
// plane imports
import { Badge } from "@makeplane/propel/components/badge";
import { Button } from "@makeplane/propel/components/button";
import {
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogHeading,
  DialogMain,
  DialogTitle,
} from "@makeplane/propel/components/dialog";
import { Icon } from "@makeplane/propel/components/icon";
import { IconButton } from "@makeplane/propel/components/icon-button";
import { InputField } from "@makeplane/propel/components/input-field";
import { SelectField } from "@makeplane/propel/components/select-field";
import { DeleteOutline, EditOutline, LockOutline, MembersOutline } from "@makeplane/propel/icons";
import { setToast } from "@plane/blocks/toast";
import { useTranslation } from "@plane/i18n";
import type { TPageCollection, TPageCollectionAccess, TPageCollectionMemberAccess } from "@plane/types";
// hooks
import { useMember } from "@/hooks/store/use-member";
import { usePageCollection } from "@/hooks/store/use-page-collection";
import { useUser } from "@/hooks/store/user";
// local imports
import {
  MEMBER_ACCESS_KEYS,
  MEMBER_ACCESS_LEVELS,
  canDeleteCollection,
  canEditCollection,
  collectionErrorMessage,
  useCollectionAccess,
} from "./helpers";

type Props = {
  workspaceSlug: string;
  projectId: string;
  onClose: () => void;
};

type TView = { kind: "list" } | { kind: "members"; collectionId: string } | { kind: "delete"; collectionId: string };

/**
 * Create, rename and delete collections, and manage who is in one. A collection's privacy is chosen when it is made
 * and cannot change: a private one is seen by its members only. Its editors rename it and manage its members; its
 * owner or a workspace admin deletes it. Deleting keeps its pages (archiving them only when asked).
 */
export const ManageCollectionsDialog = observer(function ManageCollectionsDialog(props: Props) {
  const { workspaceSlug, projectId, onClose } = props;
  const { t } = useTranslation();
  const access = useCollectionAccess(workspaceSlug, projectId);
  const { data: currentUser } = useUser();
  const { getCollections, getCollection, projectLinksMap, createCollection, renameCollection, removeCollection } =
    usePageCollection();
  const collections = getCollections(workspaceSlug) ?? [];
  const [view, setView] = useState<TView>({ kind: "list" });
  const [name, setName] = useState("");
  const [privacy, setPrivacy] = useState<TPageCollectionAccess>(0);
  const [nameError, setNameError] = useState<string | undefined>();
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [archivePages, setArchivePages] = useState(false);
  const [busy, setBusy] = useState(false);

  const pageCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const link of projectLinksMap[projectId] ?? []) counts[link.collection] = (counts[link.collection] ?? 0) + 1;
    return counts;
  }, [projectLinksMap, projectId]);

  const run = async (work: () => Promise<unknown>, success: string, failure: string) => {
    setBusy(true);
    try {
      await work();
      setToast({ type: "success", title: success });
      return true;
    } catch (error) {
      setToast({ type: "error", title: failure, message: collectionErrorMessage(t, error) });
      return false;
    } finally {
      setBusy(false);
    }
  };

  const create = async () => {
    const trimmed = name.trim();
    if (!trimmed) {
      setNameError(t("page_collections.manage.name_required"));
      return;
    }
    setNameError(undefined);
    const ok = await run(
      () => createCollection(workspaceSlug, { name: trimmed, access: privacy }),
      t("page_collections.manage.created", { name: trimmed }),
      t("page_collections.manage.create_failed")
    );
    if (ok) {
      setName("");
      setPrivacy(0);
    }
  };

  const rename = async () => {
    if (!renaming) return;
    const trimmed = renaming.name.trim();
    if (!trimmed) return;
    const ok = await run(
      () => renameCollection(workspaceSlug, renaming.id, trimmed),
      t("page_collections.manage.renamed", { name: trimmed }),
      t("page_collections.manage.rename_failed")
    );
    if (ok) setRenaming(null);
  };

  const remove = async (collection: TPageCollection) => {
    const ok = await run(
      () => removeCollection(workspaceSlug, collection.id, archivePages),
      t("page_collections.manage.deleted", { name: collection.name }),
      t("page_collections.manage.delete_failed")
    );
    if (ok) {
      setView({ kind: "list" });
      setArchivePages(false);
    }
  };

  const selected = view.kind !== "list" ? getCollection(workspaceSlug, view.collectionId) : undefined;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent size="lg">
        <DialogMain>
          <DialogHeader>
            <DialogHeading>
              <DialogTitle>
                {view.kind === "members" && selected
                  ? t("page_collections.members.title", { name: selected.name })
                  : t("page_collections.manage.title")}
              </DialogTitle>
            </DialogHeading>
          </DialogHeader>
          <DialogBody>
            {view.kind === "list" && (
              <div className="flex flex-col gap-4">
                {access.canUse && (
                  <form
                    className="flex flex-wrap items-start gap-2"
                    aria-label={t("page_collections.manage.create_title")}
                    noValidate
                    onSubmit={(event) => {
                      event.preventDefault();
                      void create();
                    }}
                  >
                    <div className="min-w-48 flex-1">
                      <InputField
                        id="collection-name"
                        name="name"
                        size="md"
                        orientation="vertical"
                        label={t("page_collections.manage.name")}
                        placeholder={t("page_collections.manage.name_placeholder")}
                        maxLength={255}
                        error={nameError}
                        value={name}
                        disabled={busy}
                        onChange={(event) => setName(event.target.value)}
                      />
                    </div>
                    <div className="w-36">
                      <SelectField<string>
                        label={t("page_collections.manage.privacy")}
                        size="md"
                        width="auto"
                        options={[
                          { value: "0", label: t("page_collections.privacy.public") },
                          { value: "1", label: t("page_collections.privacy.private") },
                        ]}
                        value={String(privacy)}
                        onValueChange={(value) => setPrivacy(value === "1" ? 1 : 0)}
                      />
                    </div>
                    <div className="pt-6">
                      <Button
                        type="submit"
                        variant="primary"
                        size="md"
                        stretch="auto"
                        label={t("page_collections.manage.create")}
                        loading={busy}
                      />
                    </div>
                    <p className="w-full text-caption-md-regular text-tertiary">
                      {t("page_collections.manage.privacy_hint")}
                    </p>
                  </form>
                )}

                {collections.length === 0 ? (
                  <p className="text-body-sm-regular text-tertiary">{t("page_collections.manage.empty")}</p>
                ) : (
                  <ul className="flex flex-col divide-y divide-subtle" aria-label={t("page_collections.manage.list")}>
                    {collections.map((collection) => {
                      const editable = canEditCollection(collection);
                      const deletable = canDeleteCollection(collection, currentUser?.id, access);
                      const isRenaming = renaming?.id === collection.id;
                      return (
                        <li
                          key={collection.id}
                          className="flex items-center justify-between gap-2 py-2"
                          data-testid="collection-row"
                        >
                          {isRenaming ? (
                            <form
                              className="flex flex-1 items-center gap-2"
                              onSubmit={(event) => {
                                event.preventDefault();
                                void rename();
                              }}
                            >
                              <div className="flex-1">
                                <InputField
                                  id={`collection-rename-${collection.id}`}
                                  name="rename"
                                  aria-label={t("page_collections.manage.name")}
                                  size="md"
                                  orientation="vertical"
                                  maxLength={255}
                                  value={renaming.name}
                                  disabled={busy}
                                  onChange={(event) => setRenaming({ id: collection.id, name: event.target.value })}
                                />
                              </div>
                              <Button
                                type="submit"
                                variant="primary"
                                size="sm"
                                stretch="auto"
                                label={t("common.save")}
                                loading={busy}
                              />
                              <Button
                                variant="ghost"
                                size="sm"
                                stretch="auto"
                                label={t("common.cancel")}
                                onClick={() => setRenaming(null)}
                              />
                            </form>
                          ) : (
                            <>
                              <div className="flex min-w-0 items-center gap-2">
                                <span className="truncate text-body-sm-medium text-primary">{collection.name}</span>
                                {collection.access === 1 && (
                                  <Badge
                                    variant="grey"
                                    size="sm"
                                    label={t("page_collections.privacy.private")}
                                    startIcon={<LockOutline className="size-3" />}
                                  />
                                )}
                                <span className="shrink-0 text-caption-md-regular text-tertiary">
                                  {t("page_collections.manage.page_count", { count: pageCounts[collection.id] ?? 0 })}
                                </span>
                              </div>
                              <div className="flex shrink-0 items-center gap-0.5">
                                <IconButton
                                  variant="ghost"
                                  size="sm"
                                  icon={<Icon icon={MembersOutline} />}
                                  aria-label={t("page_collections.manage.members_aria", { name: collection.name })}
                                  onClick={() => setView({ kind: "members", collectionId: collection.id })}
                                />
                                {editable && (
                                  <IconButton
                                    variant="ghost"
                                    size="sm"
                                    icon={<Icon icon={EditOutline} />}
                                    aria-label={t("page_collections.manage.rename_aria", { name: collection.name })}
                                    onClick={() => setRenaming({ id: collection.id, name: collection.name })}
                                  />
                                )}
                                {deletable && (
                                  <IconButton
                                    variant="ghost"
                                    size="sm"
                                    icon={<Icon icon={DeleteOutline} />}
                                    aria-label={t("page_collections.manage.delete_aria", { name: collection.name })}
                                    onClick={() => {
                                      setArchivePages(false);
                                      setView({ kind: "delete", collectionId: collection.id });
                                    }}
                                  />
                                )}
                              </div>
                            </>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            )}

            {view.kind === "members" && selected && (
              <CollectionMembers workspaceSlug={workspaceSlug} collection={selected} />
            )}

            {view.kind === "delete" && selected && (
              <div className="flex flex-col gap-3" data-testid="collection-delete">
                <p className="text-body-sm-regular text-primary">
                  {t("page_collections.delete.description", { name: selected.name })}
                </p>
                <label className="flex items-center gap-2 text-body-sm-regular text-primary">
                  <input
                    type="checkbox"
                    checked={archivePages}
                    disabled={busy}
                    onChange={(event) => setArchivePages(event.target.checked)}
                  />
                  {t("page_collections.delete.archive_pages")}
                </label>
                {selected.access === 1 && (
                  <p className="text-caption-md-regular text-tertiary">{t("page_collections.delete.private_note")}</p>
                )}
              </div>
            )}
          </DialogBody>
        </DialogMain>
        <DialogActions>
          {view.kind === "list" ? (
            <Button
              variant="secondary"
              size="md"
              stretch="auto"
              label={t("common.close")}
              disabled={busy}
              onClick={onClose}
            />
          ) : (
            <Button
              variant="secondary"
              size="md"
              stretch="auto"
              label={t("page_collections.manage.back")}
              disabled={busy}
              onClick={() => setView({ kind: "list" })}
            />
          )}
          {view.kind === "delete" && selected && (
            <Button
              variant="danger"
              size="md"
              stretch="auto"
              label={t("page_collections.delete.confirm")}
              loading={busy}
              onClick={() => void remove(selected)}
            />
          )}
        </DialogActions>
      </DialogContent>
    </Dialog>
  );
});

type MembersProps = {
  workspaceSlug: string;
  collection: TPageCollection;
};

/** A collection's members and their levels. Its editors add members, change levels and remove members; the owner's
 * own row is fixed. Anyone else sees the list. */
export const CollectionMembers = observer(function CollectionMembers({ workspaceSlug, collection }: MembersProps) {
  const { t } = useTranslation();
  const { membersMap, fetchMembers, addMember, updateMember, removeMember } = usePageCollection();
  const {
    getUserDetails,
    workspace: { workspaceMemberIds },
  } = useMember();
  const [loadFailed, setLoadFailed] = useState(false);
  const [newMember, setNewMember] = useState<string>("");
  const [newAccess, setNewAccess] = useState<TPageCollectionMemberAccess>(0);
  const [busy, setBusy] = useState(false);
  const members = membersMap[collection.id];
  const editable = canEditCollection(collection);

  useEffect(() => {
    setLoadFailed(false);
    fetchMembers(workspaceSlug, collection.id).catch(() => setLoadFailed(true));
  }, [fetchMembers, workspaceSlug, collection.id]);

  const inCollection = new Set((members ?? []).map((row) => row.member));
  const candidates = (workspaceMemberIds ?? []).filter((id) => !inCollection.has(id));
  const name = (id: string) => getUserDetails(id)?.display_name ?? t("page_collections.members.unknown");
  const accessOptions = MEMBER_ACCESS_LEVELS.map((level) => ({
    value: String(level),
    label: t(`page_collections.access.${MEMBER_ACCESS_KEYS[level]}`),
  }));

  const act = async (work: () => Promise<unknown>, failure: string) => {
    setBusy(true);
    try {
      await work();
      return true;
    } catch (error) {
      setToast({ type: "error", title: failure, message: collectionErrorMessage(t, error) });
      return false;
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-3" data-testid="collection-members">
      <p className="text-caption-md-regular text-tertiary">
        {collection.access === 1
          ? t("page_collections.members.private_hint")
          : t("page_collections.members.public_hint")}
      </p>
      {loadFailed && (
        <p className="text-caption-md-regular text-danger-primary">{t("page_collections.members.load_failed")}</p>
      )}
      <ul className="flex flex-col divide-y divide-subtle">
        {(members ?? []).map((row) => {
          const isOwner = row.member === collection.owned_by_id;
          return (
            <li key={row.id} className="flex items-center justify-between gap-2 py-1.5" data-testid="collection-member">
              <span className="truncate text-body-sm-regular text-primary">
                {name(row.member)}
                {isOwner && <span className="ml-1 text-tertiary">{t("page_collections.members.owner")}</span>}
              </span>
              <div className="flex items-center gap-1">
                {editable && !isOwner ? (
                  <div className="w-32">
                    <SelectField<string>
                      aria-label={t("page_collections.members.access_aria", { name: name(row.member) })}
                      size="md"
                      width="auto"
                      options={accessOptions}
                      value={String(row.access)}
                      disabled={busy}
                      onValueChange={(value) =>
                        value &&
                        void act(
                          () =>
                            updateMember(
                              workspaceSlug,
                              collection.id,
                              row.id,
                              Number(value) as TPageCollectionMemberAccess
                            ),
                          t("page_collections.members.update_failed")
                        )
                      }
                    />
                  </div>
                ) : (
                  <span className="text-caption-md-regular text-secondary">
                    {t(`page_collections.access.${MEMBER_ACCESS_KEYS[row.access]}`)}
                  </span>
                )}
                {editable && !isOwner && (
                  <IconButton
                    variant="ghost"
                    size="sm"
                    icon={<Icon icon={DeleteOutline} />}
                    aria-label={t("page_collections.members.remove_aria", { name: name(row.member) })}
                    disabled={busy}
                    onClick={() =>
                      void act(
                        () => removeMember(workspaceSlug, collection.id, row.id),
                        t("page_collections.members.remove_failed")
                      )
                    }
                  />
                )}
              </div>
            </li>
          );
        })}
      </ul>
      {editable && candidates.length > 0 && (
        <form
          className="flex flex-wrap items-end gap-2"
          aria-label={t("page_collections.members.add_title")}
          onSubmit={(event) => {
            event.preventDefault();
            if (!newMember) return;
            void act(
              () => addMember(workspaceSlug, collection.id, newMember, newAccess),
              t("page_collections.members.add_failed")
            ).then((ok) => {
              if (ok) setNewMember("");
              return ok;
            });
          }}
        >
          <div className="min-w-48 flex-1">
            <SelectField<string>
              label={t("page_collections.members.member")}
              size="md"
              width="auto"
              placeholder={t("page_collections.members.pick")}
              options={candidates.map((id) => ({ value: id, label: name(id) }))}
              value={newMember || null}
              onValueChange={(value) => setNewMember(value ?? "")}
            />
          </div>
          <div className="w-32">
            <SelectField<string>
              label={t("page_collections.members.access")}
              size="md"
              width="auto"
              options={accessOptions}
              value={String(newAccess)}
              onValueChange={(value) => setNewAccess(Number(value ?? 0) as TPageCollectionMemberAccess)}
            />
          </div>
          <Button
            type="submit"
            variant="primary"
            size="md"
            stretch="auto"
            label={t("page_collections.members.add")}
            disabled={!newMember}
            loading={busy}
          />
        </form>
      )}
    </div>
  );
});
