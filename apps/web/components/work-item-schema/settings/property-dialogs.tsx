/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useState } from "react";
import { observer } from "mobx-react";
// plane imports
import { Button } from "@makeplane/propel/components/button";
import { Checkbox } from "@makeplane/propel/components/checkbox";
import { Icon } from "@makeplane/propel/components/icon";
import { IconButton } from "@makeplane/propel/components/icon-button";
import { InputField } from "@makeplane/propel/components/input-field";
import { SelectField } from "@makeplane/propel/components/select-field";
import { Switch } from "@makeplane/propel/components/switch";
import { TextAreaField } from "@makeplane/propel/components/text-area-field";
import { CloseOutline } from "@makeplane/propel/icons";
import { setToast } from "@plane/blocks/toast";
import { useTranslation } from "@plane/i18n";
import type {
  TWorkItemProperty,
  TWorkItemPropertyInput,
  TWorkItemPropertyPayload,
  TWorkItemTextFormat,
  TWorkItemType,
} from "@plane/types";
// hooks
import { useWorkItemSchema } from "@/hooks/store/use-work-item-schema";
// local imports
import type { TCreatableKind, TOptionDraft } from "../helpers";
import {
  CREATABLE_KINDS,
  KIND_TO_API,
  creatableKindOf,
  defaultInput,
  isEmptyInput,
  optionChanges,
  schemaErrorMessage,
  toApiValue,
  validatePropertyValue,
} from "../helpers";
import { WorkItemPropertyValueInput } from "../property-value-input";
import { SchemaFormDialog } from "./form-dialog";

const TEXT_FORMATS: TWorkItemTextFormat[] = ["single-line", "multi-line", "readonly"];
const TEXT_FORMAT_LABEL: Record<TWorkItemTextFormat, string> = {
  "single-line": "single_line",
  "multi-line": "multi_line",
  readonly: "readonly",
};

let draftKey = 0;
const nextKey = () => `new-${++draftKey}`;

/** The default value's strings, as the API stores them, for a non-option kind. */
const defaultValueOf = (property: TWorkItemProperty, input: TWorkItemPropertyInput): string[] => {
  if (isEmptyInput(input)) return [];
  const value = toApiValue(property, input);
  return (Array.isArray(value) ? value : [value]).map(String);
};

type TPropertyFormProps = {
  workspaceSlug: string;
  /** The type a new property is attached to. */
  type: TWorkItemType;
  /** Edits this property; creates one when left out. */
  property?: TWorkItemProperty;
  onClose: () => void;
};

/**
 * Creates a custom property on a type, or edits one: its name, description, kind (fixed once created), text format,
 * whether it takes several values, whether it is required, its default value and, for a dropdown, its options.
 * Workspace admins.
 */
export const WorkItemPropertyFormDialog = observer(function WorkItemPropertyFormDialog(props: TPropertyFormProps) {
  const { workspaceSlug, type, property, onClose } = props;
  const { t } = useTranslation();
  const { createProperty, updateProperty, createOption, updateOption, deleteOption } = useWorkItemSchema();
  const editingKind = property ? creatableKindOf(property) : null;
  const [kind, setKind] = useState<TCreatableKind>(editingKind ?? "text");
  const [displayName, setDisplayName] = useState(property?.display_name ?? "");
  const [description, setDescription] = useState(property?.description ?? "");
  const [textFormat, setTextFormat] = useState<TWorkItemTextFormat>(
    (property?.settings?.display_format as TWorkItemTextFormat | undefined) ?? "single-line"
  );
  const [isMulti, setIsMulti] = useState(property?.is_multi ?? false);
  const [isRequired, setIsRequired] = useState(property?.is_required ?? false);
  const [isActive, setIsActive] = useState(property?.is_active ?? true);
  const [options, setOptions] = useState<TOptionDraft[]>(
    (property?.options ?? []).map((o) => ({ key: o.id, id: o.id, name: o.name, is_default: o.is_default }))
  );
  const [newOption, setNewOption] = useState("");
  const [defaultValue, setDefaultValue] = useState<TWorkItemPropertyInput>(
    property && kind !== "option" ? defaultInput(property) : null
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | undefined>();
  const [isSubmitting, setIsSubmitting] = useState(false);

  const api = KIND_TO_API[kind];
  const multi = api.multiCapable && isMulti;
  // The property as it will be saved, for the default value's input and its check.
  const preview: TWorkItemProperty = {
    ...(property ?? {
      id: "draft",
      name: "",
      description: "",
      sort_order: 0,
      default_value: [],
      is_active: true,
      issue_type_ids: [],
      logo_props: {},
      workspace: "",
      options: null,
    }),
    display_name: displayName,
    property_type: api.property_type,
    relation_type: api.relation_type,
    settings: kind === "text" ? { display_format: textFormat } : {},
    is_multi: multi,
    is_required: false,
    options: null,
  } as TWorkItemProperty;

  const addOption = () => {
    const name = newOption.trim();
    if (!name) return;
    if (options.some((o) => o.name.trim().toLowerCase() === name.toLowerCase())) {
      setErrors((current) => ({
        ...current,
        options: t("work_item_schema.settings.property_form.errors.option_duplicate"),
      }));
      return;
    }
    setOptions((current) => [...current, { key: nextKey(), name, is_default: false }]);
    setNewOption("");
    setErrors(({ options: _, ...rest }) => rest);
  };

  const toggleDefaultOption = (key: string, checked: boolean) =>
    setOptions((current) =>
      current.map((o) => {
        if (o.key === key) return { ...o, is_default: checked };
        // One default for a single-value dropdown.
        return checked && !multi ? { ...o, is_default: false } : o;
      })
    );

  const validate = () => {
    const found: Record<string, string> = {};
    if (!displayName.trim()) found.display_name = t("work_item_schema.settings.property_form.errors.name_required");
    if (kind === "option" && options.length === 0)
      found.options = t("work_item_schema.settings.property_form.errors.options_required");
    const names = options.map((o) => o.name.trim().toLowerCase());
    if (new Set(names).size !== names.length)
      found.options = t("work_item_schema.settings.property_form.errors.option_duplicate");
    if (kind !== "option" && kind !== "text") {
      const invalid = validatePropertyValue(preview, defaultValue);
      if (invalid) found.default = t(`work_item_schema.value.errors.${invalid}`);
    }
    setErrors(found);
    return Object.keys(found).length === 0;
  };

  const submit = async () => {
    if (!validate()) return;
    setError(undefined);
    setIsSubmitting(true);
    const data: TWorkItemPropertyPayload = {
      display_name: displayName.trim(),
      description,
      is_required: isRequired,
      is_active: isActive,
      ...(kind === "text" ? { settings: { display_format: textFormat } } : {}),
      ...(kind !== "option" ? { default_value: defaultValueOf(preview, defaultValue) } : {}),
    };
    try {
      if (!property) {
        await createProperty(workspaceSlug, type.id, {
          ...data,
          property_type: api.property_type,
          relation_type: api.relation_type,
          is_multi: multi,
          ...(kind === "option"
            ? { options: options.map((o) => ({ name: o.name.trim(), is_default: o.is_default })) }
            : {}),
        });
      } else {
        await updateProperty(workspaceSlug, property.id, { ...data, ...(api.multiCapable ? { is_multi: multi } : {}) });
        if (kind === "option") {
          const changes = optionChanges(property.options, options);
          // In order, so a refused change stops the rest: deletes, then renames, then new options.
          /* oxlint-disable no-await-in-loop */
          for (const id of changes.remove) await deleteOption(workspaceSlug, property.id, id);
          for (const option of changes.update)
            await updateOption(workspaceSlug, property.id, option.id, {
              name: option.name,
              is_default: option.is_default,
            });
          for (const option of changes.create)
            await createOption(workspaceSlug, property.id, {
              name: option.name,
              is_default: option.is_default,
              sort_order: (property.options?.length ?? 0) * 1000 + (option.i + 1) * 1000,
            });
          /* oxlint-enable no-await-in-loop */
        }
      }
      setToast({ type: "success", title: t("work_item_schema.settings.properties.saved_toast") });
      onClose();
    } catch (caught) {
      setError(schemaErrorMessage(t, caught));
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <SchemaFormDialog
      id="work-item-property-form"
      title={t(
        property
          ? "work_item_schema.settings.property_form.edit_title"
          : "work_item_schema.settings.property_form.create_title"
      )}
      submitLabel={t(
        property ? "work_item_schema.settings.property_form.save" : "work_item_schema.settings.property_form.create"
      )}
      isSubmitting={isSubmitting}
      error={error}
      onSubmit={() => void submit()}
      onClose={onClose}
    >
      <InputField
        id="work-item-property-name"
        name="display_name"
        size="lg"
        orientation="vertical"
        label={t("work_item_schema.settings.property_form.name")}
        placeholder={t("work_item_schema.settings.property_form.name_placeholder")}
        required
        maxLength={255}
        value={displayName}
        onChange={(event) => setDisplayName(event.target.value)}
        {...(errors.display_name ? { error: errors.display_name } : {})}
      />
      <TextAreaField
        id="work-item-property-description"
        name="description"
        size="lg"
        label={t("work_item_schema.settings.property_form.description")}
        value={description}
        onChange={(event) => setDescription(event.target.value)}
      />
      <SelectField<TCreatableKind>
        label={t("work_item_schema.settings.property_form.kind")}
        size="lg"
        width="auto"
        hint={property ? t("work_item_schema.settings.property_form.kind_locked") : undefined}
        options={CREATABLE_KINDS.map((value) => ({
          value,
          label: t(`work_item_schema.settings.property_form.kinds.${value}`),
        }))}
        value={kind}
        disabled={!!property}
        onValueChange={(next) => {
          if (!next) return;
          setKind(next);
          setDefaultValue(null);
          setErrors({});
        }}
      />
      {kind === "text" && (
        <SelectField<TWorkItemTextFormat>
          label={t("work_item_schema.settings.property_form.text_format")}
          size="lg"
          width="auto"
          options={TEXT_FORMATS.map((value) => ({
            value,
            label: t(`work_item_schema.settings.property_form.text_formats.${TEXT_FORMAT_LABEL[value]}`),
          }))}
          value={textFormat}
          onValueChange={(next) => next && setTextFormat(next)}
        />
      )}
      {api.multiCapable && (
        <label className="flex items-center justify-between gap-4">
          <span className="text-body-sm-medium text-primary">{t("work_item_schema.settings.property_form.multi")}</span>
          <Switch
            size="md"
            checked={isMulti}
            onCheckedChange={(checked) => {
              setIsMulti(checked);
              setDefaultValue(null);
            }}
            aria-label={t("work_item_schema.settings.property_form.multi")}
          />
        </label>
      )}
      <label className="flex items-start justify-between gap-4">
        <span className="flex flex-col gap-0.5">
          <span className="text-body-sm-medium text-primary">
            {t("work_item_schema.settings.property_form.required")}
          </span>
          <span className="text-body-xs-regular text-tertiary">
            {t("work_item_schema.settings.property_form.required_description")}
          </span>
        </span>
        <Switch
          size="md"
          checked={isRequired}
          onCheckedChange={setIsRequired}
          aria-label={t("work_item_schema.settings.property_form.required")}
        />
      </label>
      {property && (
        <label className="flex items-center justify-between gap-4">
          <span className="text-body-sm-medium text-primary">
            {t("work_item_schema.settings.property_form.active")}
          </span>
          <Switch
            size="md"
            checked={isActive}
            onCheckedChange={setIsActive}
            aria-label={t("work_item_schema.settings.property_form.active")}
          />
        </label>
      )}

      {kind === "option" && (
        <fieldset className="flex flex-col gap-2" data-testid="property-options">
          <legend className="pb-1 text-body-sm-medium text-primary">
            {t("work_item_schema.settings.property_form.options")}
          </legend>
          {options.map((option) => (
            <div key={option.key} className="flex items-center gap-2">
              <InputField
                size="md"
                orientation="vertical"
                aria-label={t("work_item_schema.settings.property_form.options")}
                value={option.name}
                maxLength={255}
                onChange={(event) =>
                  setOptions((current) =>
                    current.map((o) => (o.key === option.key ? { ...o, name: event.target.value } : o))
                  )
                }
              />
              <label className="flex shrink-0 items-center gap-1.5 text-body-xs-regular text-secondary">
                <Checkbox
                  checked={option.is_default}
                  onCheckedChange={(checked) => toggleDefaultOption(option.key, checked === true)}
                />
                {t("work_item_schema.settings.property_form.option_default")}
              </label>
              <IconButton
                variant="ghost"
                size="sm"
                icon={<Icon icon={CloseOutline} />}
                aria-label={t("work_item_schema.settings.property_form.remove_option", { name: option.name })}
                onClick={() => setOptions((current) => current.filter((o) => o.key !== option.key))}
              />
            </div>
          ))}
          <div className="flex items-center gap-2">
            <InputField
              size="md"
              orientation="vertical"
              aria-label={t("work_item_schema.settings.property_form.add_option")}
              placeholder={t("work_item_schema.settings.property_form.option_placeholder")}
              value={newOption}
              maxLength={255}
              onChange={(event) => setNewOption(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  addOption();
                }
              }}
            />
            <Button
              type="button"
              variant="secondary"
              size="md"
              stretch="auto"
              label={t("work_item_schema.settings.property_form.add_option")}
              onClick={addOption}
            />
          </div>
          {errors.options && (
            <p role="alert" className="text-body-xs-regular text-danger-primary">
              {errors.options}
            </p>
          )}
        </fieldset>
      )}

      {kind !== "option" && !(kind === "text" && textFormat === "readonly") && (
        <div className="flex flex-col gap-1" data-testid="property-default">
          <span className="text-body-sm-medium text-primary">
            {t("work_item_schema.settings.property_form.default")}
          </span>
          <WorkItemPropertyValueInput
            workspaceSlug={workspaceSlug}
            property={{ ...preview, display_name: t("work_item_schema.settings.property_form.default") }}
            value={defaultValue}
            onChange={(next) => {
              setDefaultValue(next);
              setErrors(({ default: _, ...rest }) => rest);
            }}
            error={errors.default}
            compact
          />
        </div>
      )}
    </SchemaFormDialog>
  );
});

type TAttachProps = {
  workspaceSlug: string;
  type: TWorkItemType;
  onClose: () => void;
};

/** Adds workspace properties that the type does not have yet. Workspace admins. */
export const AttachPropertiesDialog = observer(function AttachPropertiesDialog(props: TAttachProps) {
  const { workspaceSlug, type, onClose } = props;
  const { t } = useTranslation();
  const { workspaceProperties, attachProperties } = useWorkItemSchema();
  const [selected, setSelected] = useState<string[]>([]);
  const [error, setError] = useState<string | undefined>();
  const [isSubmitting, setIsSubmitting] = useState(false);
  const available = (workspaceProperties[workspaceSlug] ?? []).filter((p) => !p.issue_type_ids.includes(type.id));

  const submit = async () => {
    setError(undefined);
    setIsSubmitting(true);
    try {
      await attachProperties(workspaceSlug, type.id, selected);
      setToast({ type: "success", title: t("work_item_schema.settings.properties.saved_toast") });
      onClose();
    } catch (caught) {
      setError(schemaErrorMessage(t, caught));
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <SchemaFormDialog
      id="work-item-property-attach"
      title={t("work_item_schema.settings.properties.attach_title")}
      description={t("work_item_schema.settings.properties.attach_description", { name: type.name })}
      submitLabel={t("work_item_schema.settings.properties.attach_submit")}
      isSubmitting={isSubmitting}
      submitDisabled={selected.length === 0}
      error={error}
      onSubmit={() => void submit()}
      onClose={onClose}
    >
      {available.length === 0 ? (
        <p className="text-body-xs-regular text-tertiary">{t("work_item_schema.settings.properties.attach_empty")}</p>
      ) : (
        <SelectField<string, true>
          label={t("work_item_schema.settings.properties.attach_label")}
          size="lg"
          width="auto"
          multiple
          options={available.map((p) => ({ value: p.id, label: p.display_name }))}
          value={selected}
          onValueChange={(next) => setSelected(next ?? [])}
        />
      )}
    </SchemaFormDialog>
  );
});
