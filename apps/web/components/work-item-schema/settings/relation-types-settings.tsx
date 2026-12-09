/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useState } from "react";
import { observer } from "mobx-react";
// plane imports
import { Badge } from "@makeplane/propel/components/badge";
import { Button } from "@makeplane/propel/components/button";
import { Icon } from "@makeplane/propel/components/icon";
import { IconButton } from "@makeplane/propel/components/icon-button";
import { InputField } from "@makeplane/propel/components/input-field";
import { Switch } from "@makeplane/propel/components/switch";
import { DeleteOutline, EditOutline } from "@makeplane/propel/icons";
import { ConfirmDialog } from "@plane/blocks/dialog";
import { Loader } from "@plane/blocks/skeleton";
import { setToast } from "@plane/blocks/toast";
import { useTranslation } from "@plane/i18n";
import type { TWorkItemRelationDefinition } from "@plane/types";
// hooks
import { useWorkItemSchema } from "@/hooks/store/use-work-item-schema";
// local imports
import { schemaErrorMessage } from "../helpers";
import { useWorkItemSchemaAccess } from "../use-schema-access";
import { SchemaFormDialog } from "./form-dialog";

type Props = {
  workspaceSlug: string;
  projectId: string;
};

/**
 * Project settings → Relation types: the workspace's relation definitions, after the built-in ones. Workspace admins
 * create, edit and delete them; everyone else reads.
 */
export const RelationTypesSettings = observer(function RelationTypesSettings({ workspaceSlug, projectId }: Props) {
  const { t } = useTranslation();
  const { fetchRelationDefinitions, relationDefinitions, deleteRelationDefinition } = useWorkItemSchema();
  const { canEditCatalogue } = useWorkItemSchemaAccess(workspaceSlug, projectId);
  const [loadFailed, setLoadFailed] = useState(false);
  const [editing, setEditing] = useState<TWorkItemRelationDefinition | "new" | null>(null);
  const [deleting, setDeleting] = useState<TWorkItemRelationDefinition | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  useEffect(() => {
    setLoadFailed(false);
    fetchRelationDefinitions(workspaceSlug).catch(() => setLoadFailed(true));
  }, [workspaceSlug, fetchRelationDefinitions]);

  const definitions = relationDefinitions[workspaceSlug];
  if (loadFailed)
    return <p className="text-body-xs-regular text-danger-primary">{t("work_item_schema.errors.generic")}</p>;
  if (!definitions)
    return (
      <Loader className="flex flex-col gap-3">
        <Loader.Item height="48px" />
      </Loader>
    );

  const custom = definitions.filter((d) => !d.is_built_in);

  const remove = async () => {
    if (!deleting) return;
    setIsDeleting(true);
    try {
      await deleteRelationDefinition(workspaceSlug, deleting.id);
      setToast({ type: "success", title: t("work_item_schema.settings.relations.deleted_toast") });
      setDeleting(null);
    } catch (error) {
      setToast({
        type: "error",
        title: t("work_item_schema.toasts.delete_failed"),
        message: schemaErrorMessage(t, error),
      });
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <div className="flex flex-col gap-6" data-testid="relation-types-settings">
      {!canEditCatalogue && (
        <p className="rounded-md bg-layer-2 px-3 py-2 text-body-xs-regular text-secondary">
          {t("work_item_schema.settings.relations.read_only")}
        </p>
      )}
      {canEditCatalogue && (
        <div>
          <Button
            variant="primary"
            size="md"
            stretch="auto"
            label={t("work_item_schema.settings.relations.create")}
            onClick={() => setEditing("new")}
          />
        </div>
      )}
      <ul className="flex flex-col gap-2">
        {definitions.map((definition) => (
          <li
            key={definition.id}
            className="flex items-center gap-3 rounded-md border border-subtle px-4 py-3"
            data-testid={`relation-type-${definition.id}`}
          >
            {definition.color && (
              <span className="size-3 shrink-0 rounded-full" style={{ backgroundColor: definition.color }} />
            )}
            <div className="flex min-w-0 grow flex-col gap-0.5">
              <span className="flex items-center gap-2">
                <span className="truncate text-body-sm-medium text-primary">{definition.name}</span>
                {definition.is_built_in && (
                  <Badge size="xs" variant="grey" label={t("work_item_schema.settings.relations.built_in")} />
                )}
                {!definition.is_active && (
                  <Badge size="xs" variant="grey" label={t("work_item_schema.settings.relations.inactive")} />
                )}
              </span>
              <span className="text-body-xs-regular text-tertiary">
                {t("work_item_schema.settings.relations.labels", {
                  outward: definition.outward,
                  inward: definition.inward,
                })}
              </span>
            </div>
            {canEditCatalogue && !definition.is_built_in && (
              <>
                <IconButton
                  variant="ghost"
                  size="sm"
                  icon={<Icon icon={EditOutline} />}
                  aria-label={t("work_item_schema.settings.relations.edit")}
                  onClick={() => setEditing(definition)}
                />
                <IconButton
                  variant="ghost"
                  size="sm"
                  icon={<Icon icon={DeleteOutline} />}
                  aria-label={t("work_item_schema.settings.relations.delete")}
                  onClick={() => setDeleting(definition)}
                />
              </>
            )}
          </li>
        ))}
      </ul>
      {custom.length === 0 && (
        <p className="text-body-xs-regular text-tertiary">{t("work_item_schema.settings.relations.empty")}</p>
      )}

      {editing && (
        <RelationTypeFormDialog
          workspaceSlug={workspaceSlug}
          definition={editing === "new" ? undefined : editing}
          onClose={() => setEditing(null)}
        />
      )}
      <ConfirmDialog
        isOpen={!!deleting}
        handleClose={() => setDeleting(null)}
        handleSubmit={remove}
        isSubmitting={isDeleting}
        title={t("work_item_schema.settings.relations.delete_title", { name: deleting?.name ?? "" })}
        content={t("work_item_schema.settings.relations.delete_description")}
      />
    </div>
  );
});

type TFormProps = {
  workspaceSlug: string;
  definition?: TWorkItemRelationDefinition;
  onClose: () => void;
};

/** Creates or edits a relation definition: its name, outward and inward labels, and whether it is offered. */
export const RelationTypeFormDialog = observer(function RelationTypeFormDialog(props: TFormProps) {
  const { workspaceSlug, definition, onClose } = props;
  const { t } = useTranslation();
  const { createRelationDefinition, updateRelationDefinition } = useWorkItemSchema();
  const [name, setName] = useState(definition?.name ?? "");
  const [outward, setOutward] = useState(definition?.outward ?? "");
  const [inward, setInward] = useState(definition?.inward ?? "");
  const [isActive, setIsActive] = useState(definition?.is_active ?? true);
  const [nameError, setNameError] = useState<string | undefined>();
  const [error, setError] = useState<string | undefined>();
  const [isSubmitting, setIsSubmitting] = useState(false);

  const submit = async () => {
    if (!name.trim()) {
      setNameError(t("work_item_schema.settings.relation_form.name_required"));
      return;
    }
    setError(undefined);
    setIsSubmitting(true);
    // An empty inward label makes the relation read the same from both sides.
    const data = {
      name: name.trim(),
      outward: outward.trim() || name.trim(),
      inward: inward.trim() || outward.trim() || name.trim(),
      is_active: isActive,
    };
    try {
      if (definition) await updateRelationDefinition(workspaceSlug, definition.id, data);
      else await createRelationDefinition(workspaceSlug, data);
      setToast({
        type: "success",
        title: t(
          definition
            ? "work_item_schema.settings.relation_form.saved_toast"
            : "work_item_schema.settings.relation_form.created_toast"
        ),
      });
      onClose();
    } catch (caught) {
      setError(schemaErrorMessage(t, caught));
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <SchemaFormDialog
      id="relation-type-form"
      title={t(
        definition
          ? "work_item_schema.settings.relation_form.edit_title"
          : "work_item_schema.settings.relation_form.create_title"
      )}
      submitLabel={t(
        definition ? "work_item_schema.settings.relation_form.save" : "work_item_schema.settings.relation_form.create"
      )}
      isSubmitting={isSubmitting}
      error={error}
      onSubmit={() => void submit()}
      onClose={onClose}
    >
      <InputField
        id="relation-type-name"
        name="name"
        size="lg"
        orientation="vertical"
        label={t("work_item_schema.settings.relation_form.name")}
        placeholder={t("work_item_schema.settings.relation_form.name_placeholder")}
        required
        maxLength={255}
        value={name}
        onChange={(event) => {
          setName(event.target.value);
          setNameError(undefined);
        }}
        {...(nameError ? { error: nameError } : {})}
      />
      <InputField
        id="relation-type-outward"
        name="outward"
        size="lg"
        orientation="vertical"
        label={t("work_item_schema.settings.relation_form.outward")}
        hint={t("work_item_schema.settings.relation_form.outward_hint")}
        maxLength={255}
        value={outward}
        onChange={(event) => setOutward(event.target.value)}
      />
      <InputField
        id="relation-type-inward"
        name="inward"
        size="lg"
        orientation="vertical"
        label={t("work_item_schema.settings.relation_form.inward")}
        hint={t("work_item_schema.settings.relation_form.inward_hint")}
        maxLength={255}
        value={inward}
        onChange={(event) => setInward(event.target.value)}
      />
      {definition && (
        <label className="flex items-center justify-between gap-4">
          <span className="text-body-sm-medium text-primary">
            {t("work_item_schema.settings.relation_form.active")}
          </span>
          <Switch
            size="md"
            checked={isActive}
            onCheckedChange={setIsActive}
            aria-label={t("work_item_schema.settings.relation_form.active")}
          />
        </label>
      )}
    </SchemaFormDialog>
  );
});
