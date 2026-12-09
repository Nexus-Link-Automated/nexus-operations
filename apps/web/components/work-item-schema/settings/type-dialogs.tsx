/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useState } from "react";
import { observer } from "mobx-react";
// plane imports
import { InputField } from "@makeplane/propel/components/input-field";
import { SelectField } from "@makeplane/propel/components/select-field";
import { Switch } from "@makeplane/propel/components/switch";
import { TextAreaField } from "@makeplane/propel/components/text-area-field";
import { setToast } from "@plane/blocks/toast";
import { useTranslation } from "@plane/i18n";
import type { TWorkItemType } from "@plane/types";
// hooks
import { useWorkItemSchema } from "@/hooks/store/use-work-item-schema";
// local imports
import { schemaErrorMessage } from "../helpers";
import { SchemaFormDialog } from "./form-dialog";

type TTypeFormProps = {
  workspaceSlug: string;
  projectId: string;
  /** Edits this type; creates one in the project when left out. */
  type?: TWorkItemType;
  onClose: () => void;
};

/** Creates a work item type straight into the project, or edits one. Workspace admins. */
export const WorkItemTypeFormDialog = observer(function WorkItemTypeFormDialog(props: TTypeFormProps) {
  const { workspaceSlug, projectId, type, onClose } = props;
  const { t } = useTranslation();
  const { createType, updateType } = useWorkItemSchema();
  const [name, setName] = useState(type?.name ?? "");
  const [description, setDescription] = useState(type?.description ?? "");
  const [isActive, setIsActive] = useState(type?.is_active ?? true);
  const [nameError, setNameError] = useState<string | undefined>();
  const [error, setError] = useState<string | undefined>();
  const [isSubmitting, setIsSubmitting] = useState(false);

  const submit = async () => {
    if (!name.trim()) {
      setNameError(t("work_item_schema.settings.type_form.name_required"));
      return;
    }
    setError(undefined);
    setIsSubmitting(true);
    try {
      const data = { name: name.trim(), description, is_active: isActive };
      if (type) await updateType(workspaceSlug, type.id, data);
      else await createType(workspaceSlug, data, projectId);
      setToast({
        type: "success",
        title: t(
          type ? "work_item_schema.settings.type_form.saved_toast" : "work_item_schema.settings.type_form.created_toast"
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
      id="work-item-type-form"
      title={t(
        type ? "work_item_schema.settings.type_form.edit_title" : "work_item_schema.settings.type_form.create_title"
      )}
      submitLabel={t(type ? "work_item_schema.settings.type_form.save" : "work_item_schema.settings.type_form.create")}
      isSubmitting={isSubmitting}
      error={error}
      onSubmit={() => void submit()}
      onClose={onClose}
    >
      <InputField
        id="work-item-type-name"
        name="name"
        size="lg"
        orientation="vertical"
        label={t("work_item_schema.settings.type_form.name")}
        placeholder={t("work_item_schema.settings.type_form.name_placeholder")}
        required
        maxLength={255}
        value={name}
        onChange={(event) => {
          setName(event.target.value);
          setNameError(undefined);
        }}
        {...(nameError ? { error: nameError } : {})}
      />
      <TextAreaField
        id="work-item-type-description"
        name="description"
        size="lg"
        label={t("work_item_schema.settings.type_form.description")}
        placeholder={t("work_item_schema.settings.type_form.description_placeholder")}
        value={description}
        onChange={(event) => setDescription(event.target.value)}
      />
      {type && (
        <label className="flex items-start justify-between gap-4">
          <span className="flex flex-col gap-0.5">
            <span className="text-body-sm-medium text-primary">{t("work_item_schema.settings.type_form.active")}</span>
            <span className="text-body-xs-regular text-tertiary">
              {t("work_item_schema.settings.type_form.active_description")}
            </span>
          </span>
          <Switch
            size="md"
            checked={isActive}
            onCheckedChange={setIsActive}
            aria-label={t("work_item_schema.settings.type_form.active")}
          />
        </label>
      )}
    </SchemaFormDialog>
  );
});

type TImportProps = {
  workspaceSlug: string;
  projectId: string;
  onClose: () => void;
};

/** Imports workspace types the project does not use yet. Project admins. */
export const ImportWorkItemTypesDialog = observer(function ImportWorkItemTypesDialog(props: TImportProps) {
  const { workspaceSlug, projectId, onClose } = props;
  const { t } = useTranslation();
  const { workspaceTypes, getProjectTypes, importTypes } = useWorkItemSchema();
  const [selected, setSelected] = useState<string[]>([]);
  const [error, setError] = useState<string | undefined>();
  const [isSubmitting, setIsSubmitting] = useState(false);
  const inProject = new Set((getProjectTypes(projectId) ?? []).map((type) => type.id));
  const available = (workspaceTypes[workspaceSlug] ?? []).filter((type) => !inProject.has(type.id) && type.is_active);

  const submit = async () => {
    setError(undefined);
    setIsSubmitting(true);
    try {
      await importTypes(workspaceSlug, projectId, selected);
      setToast({ type: "success", title: t("work_item_schema.settings.types.imported_toast") });
      onClose();
    } catch (caught) {
      setError(schemaErrorMessage(t, caught));
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <SchemaFormDialog
      id="work-item-type-import"
      title={t("work_item_schema.settings.types.import_title")}
      description={t("work_item_schema.settings.types.import_description")}
      submitLabel={t("work_item_schema.settings.types.import_submit")}
      isSubmitting={isSubmitting}
      submitDisabled={selected.length === 0}
      error={error}
      onSubmit={() => void submit()}
      onClose={onClose}
    >
      {available.length === 0 ? (
        <p className="text-body-xs-regular text-tertiary">{t("work_item_schema.settings.types.import_empty")}</p>
      ) : (
        <SelectField<string, true>
          label={t("work_item_schema.settings.types.label")}
          size="lg"
          width="auto"
          multiple
          options={available.map((type) => ({ value: type.id, label: type.name }))}
          value={selected}
          onValueChange={(next) => setSelected(next ?? [])}
        />
      )}
    </SchemaFormDialog>
  );
});
