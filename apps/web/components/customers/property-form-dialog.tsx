/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useState } from "react";
// plane imports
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
import { IconButton } from "@makeplane/propel/components/icon-button";
import { Icon } from "@makeplane/propel/components/icon";
import { InputField } from "@makeplane/propel/components/input-field";
import { SelectField } from "@makeplane/propel/components/select-field";
import { SwitchField } from "@makeplane/propel/components/switch-field";
import { TextAreaField } from "@makeplane/propel/components/text-area-field";
import { CloseOutline } from "@makeplane/propel/icons";
import { setToast } from "@plane/blocks/toast";
import { useTranslation } from "@plane/i18n";
import type {
  TCustomerProperty,
  TCustomerPropertyOptionInput,
  TCustomerPropertyPayload,
  TCustomerPropertyType,
  TCustomerRelationType,
} from "@plane/types";
import { CUSTOMER_PROPERTY_TYPES, CUSTOMER_RELATION_TYPES } from "@plane/types";
// local imports
import { customerErrorMessage } from "./helpers";

type TOptionRow = { key: string; id?: string; name: string };

type Props = {
  /** The property to edit; left out to add one. */
  property?: TCustomerProperty;
  /** Saves the property (with its added and renamed options); a refusal is thrown. */
  onSubmit: (data: TCustomerPropertyPayload) => Promise<unknown>;
  /** Removes an existing option for good (and the values that picked it); a refusal is thrown. */
  onRemoveOption: (optionId: string) => Promise<void>;
  onClose: () => void;
};

let optionKey = 0;
const nextKey = () => `new-${++optionKey}`;

/** The dialog's errors as i18n keys, or an empty object when it may be sent. */
export const validateProperty = (displayName: string, type: TCustomerPropertyType, options: TOptionRow[]) => {
  const errors: Record<string, string> = {};
  if (!displayName.trim()) errors.display_name = "customers.properties.form.name_required";
  if (type === "OPTION") {
    const names = options.map((option) => option.name.trim().toLowerCase()).filter(Boolean);
    if (names.length === 0) errors.options = "customers.properties.form.options_required";
    else if (new Set(names).size !== names.length) errors.options = "customers.properties.form.duplicate_option";
  }
  return errors;
};

/**
 * Adds a customer property or changes one: its name, description, type (fixed once created, since the API refuses a
 * type change while customers hold values), the related object for a relation, whether it is required, takes several
 * values, or is shown at all, and an option property's options. Removing an existing option asks first: the
 * customers' values that picked it go too.
 */
export function CustomerPropertyFormDialog({ property, onSubmit, onRemoveOption, onClose }: Props) {
  const { t } = useTranslation();
  const isEdit = !!property;
  const [displayName, setDisplayName] = useState(property?.display_name ?? "");
  const [description, setDescription] = useState(property?.description ?? "");
  const [type, setType] = useState<TCustomerPropertyType>(property?.property_type ?? "TEXT");
  const [relationType, setRelationType] = useState<TCustomerRelationType>(property?.relation_type ?? "USER");
  const [isRequired, setIsRequired] = useState(property?.is_required ?? false);
  const [isMulti, setIsMulti] = useState(property?.is_multi ?? false);
  const [isActive, setIsActive] = useState(property?.is_active ?? true);
  const [options, setOptions] = useState<TOptionRow[]>(() =>
    property?.options.length
      ? property.options.map((option) => ({ key: option.id, id: option.id, name: option.name }))
      : [{ key: nextKey(), name: "" }]
  );
  const [confirmRemove, setConfirmRemove] = useState<TOptionRow | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [isSubmitting, setIsSubmitting] = useState(false);
  const takesMany = type === "OPTION" || type === "RELATION" || type === "TEXT";

  const optionChanges = (): TCustomerPropertyOptionInput[] => {
    const before = new Map((property?.options ?? []).map((option) => [option.id, option.name]));
    return options
      .filter((option) => option.name.trim())
      .filter((option) => !option.id || before.get(option.id) !== option.name.trim())
      .map((option) => (option.id ? { id: option.id, name: option.name.trim() } : { name: option.name.trim() }));
  };

  const handleSubmit = async () => {
    const found = validateProperty(displayName, type, options);
    setErrors(Object.fromEntries(Object.entries(found).map(([key, value]) => [key, t(value)])));
    if (Object.keys(found).length > 0) return;

    const data: TCustomerPropertyPayload = {};
    const changed = <K extends keyof TCustomerPropertyPayload>(key: K, value: TCustomerPropertyPayload[K]) => {
      if (!property || (property as unknown as Record<string, unknown>)[key] !== value) data[key] = value;
    };
    changed("display_name", displayName.trim());
    changed("description", description.trim() || null);
    if (!property) data.property_type = type;
    if (type === "RELATION") changed("relation_type", relationType);
    changed("is_required", isRequired);
    changed("is_multi", takesMany ? isMulti : false);
    changed("is_active", isActive);
    if (type === "OPTION") {
      const changes = optionChanges();
      if (changes.length > 0) data.options = changes;
    }
    if (property && Object.keys(data).length === 0) {
      onClose();
      return;
    }
    setIsSubmitting(true);
    try {
      await onSubmit(data);
      setToast({
        type: "success",
        title: t(isEdit ? "customers.properties.toasts.updated" : "customers.properties.toasts.created"),
      });
      onClose();
    } catch (error) {
      setToast({
        type: "error",
        title: t(isEdit ? "customers.properties.toasts.update_failed" : "customers.properties.toasts.create_failed"),
        message: customerErrorMessage(t, error),
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  const removeOption = async (row: TOptionRow) => {
    if (!row.id) {
      setOptions((current) => current.filter((option) => option.key !== row.key));
      return;
    }
    setIsSubmitting(true);
    try {
      await onRemoveOption(row.id);
      setOptions((current) => current.filter((option) => option.key !== row.key));
      setToast({ type: "success", title: t("customers.properties.toasts.option_removed") });
      setConfirmRemove(null);
    } catch (error) {
      setToast({
        type: "error",
        title: t("customers.properties.toasts.option_remove_failed"),
        message: customerErrorMessage(t, error),
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !isSubmitting) onClose();
      }}
    >
      <DialogContent size="md">
        <DialogMain>
          <DialogHeader>
            <DialogHeading>
              <DialogTitle>
                {property
                  ? t("customers.properties.form.edit_title", { name: property.display_name })
                  : t("customers.properties.form.create_title")}
              </DialogTitle>
            </DialogHeading>
          </DialogHeader>
          <DialogBody>
            <form
              id="customer-property-form"
              className="flex flex-col gap-4"
              noValidate
              onSubmit={(event) => {
                event.preventDefault();
                void handleSubmit();
              }}
            >
              <InputField
                id="customer-property-name"
                name="display_name"
                size="lg"
                orientation="vertical"
                label={t("customers.properties.form.display_name")}
                placeholder={t("customers.properties.form.display_name_placeholder")}
                required
                autoComplete="off"
                maxLength={255}
                value={displayName}
                disabled={isSubmitting}
                onChange={(event) => setDisplayName(event.target.value)}
                {...(errors.display_name ? { error: errors.display_name } : {})}
              />
              <TextAreaField
                id="customer-property-description"
                name="description"
                size="lg"
                resize="none"
                autoResize
                maxRows={4}
                label={t("customers.properties.form.description")}
                value={description}
                disabled={isSubmitting}
                onChange={(event) => setDescription(event.target.value)}
              />
              <SelectField<TCustomerPropertyType>
                label={t("customers.properties.form.type")}
                hint={isEdit ? t("customers.properties.form.type_locked") : undefined}
                size="lg"
                width="auto"
                options={CUSTOMER_PROPERTY_TYPES.map((value) => ({
                  value,
                  label: t(`customers.properties.type.${value}`),
                }))}
                value={type}
                disabled={isSubmitting || isEdit}
                onValueChange={(value) => value && setType(value)}
              />
              {type === "RELATION" && (
                <SelectField<TCustomerRelationType>
                  label={t("customers.properties.form.relation_type")}
                  size="lg"
                  width="auto"
                  options={CUSTOMER_RELATION_TYPES.map((value) => ({
                    value,
                    label: t(`customers.properties.relation_type.${value}`),
                  }))}
                  value={relationType}
                  disabled={isSubmitting}
                  onValueChange={(value) => value && setRelationType(value)}
                />
              )}
              {type === "OPTION" && (
                <fieldset className="flex flex-col gap-2" aria-label={t("customers.properties.form.options")}>
                  <legend className="mb-1 text-body-xs-medium text-secondary">
                    {t("customers.properties.form.options")}
                  </legend>
                  {options.map((option, index) => (
                    <div key={option.key} className="flex items-center gap-2">
                      <div className="grow">
                        <InputField
                          id={`customer-property-option-${option.key}`}
                          name={`option-${index}`}
                          aria-label={t("customers.properties.form.option_label", { number: index + 1 })}
                          size="md"
                          orientation="vertical"
                          placeholder={t("customers.properties.form.option_placeholder")}
                          autoComplete="off"
                          maxLength={255}
                          value={option.name}
                          disabled={isSubmitting}
                          onChange={(event) => {
                            const name = event.target.value;
                            setOptions((current) =>
                              current.map((row) => (row.key === option.key ? { ...row, name } : row))
                            );
                          }}
                        />
                      </div>
                      <IconButton
                        variant="ghost"
                        size="sm"
                        icon={<Icon icon={CloseOutline} />}
                        aria-label={t("customers.properties.form.remove_option", {
                          name: option.name || index + 1,
                        })}
                        disabled={isSubmitting}
                        onClick={() => (option.id ? setConfirmRemove(option) : void removeOption(option))}
                      />
                    </div>
                  ))}
                  {errors.options && (
                    <p role="alert" className="text-caption-md-regular text-danger-primary">
                      {errors.options}
                    </p>
                  )}
                  {confirmRemove && (
                    <div
                      role="alertdialog"
                      aria-label={t("customers.properties.option_dialog.title", { name: confirmRemove.name })}
                      className="flex flex-col gap-2 rounded-md border border-danger-subtle bg-danger-subtle px-3 py-2"
                    >
                      <span className="text-caption-md-regular text-primary">
                        {t("customers.properties.option_dialog.description", { name: confirmRemove.name })}
                      </span>
                      <div className="flex gap-2">
                        <Button
                          variant="danger"
                          size="sm"
                          stretch="auto"
                          label={t("customers.properties.option_dialog.confirm")}
                          loading={isSubmitting}
                          onClick={() => void removeOption(confirmRemove)}
                        />
                        <Button
                          variant="secondary"
                          size="sm"
                          stretch="auto"
                          label={t("common.cancel")}
                          disabled={isSubmitting}
                          onClick={() => setConfirmRemove(null)}
                        />
                      </div>
                    </div>
                  )}
                  <div>
                    <Button
                      variant="ghost"
                      size="sm"
                      stretch="auto"
                      label={t("customers.properties.form.add_option")}
                      disabled={isSubmitting}
                      onClick={() => setOptions((current) => [...current, { key: nextKey(), name: "" }])}
                    />
                  </div>
                </fieldset>
              )}
              <SwitchField
                name="is_required"
                size="md"
                switchSize="md"
                label={t("customers.properties.form.required")}
                checked={isRequired}
                disabled={isSubmitting}
                onCheckedChange={setIsRequired}
              />
              {takesMany && (
                <SwitchField
                  name="is_multi"
                  size="md"
                  switchSize="md"
                  label={t("customers.properties.form.multi")}
                  checked={isMulti}
                  disabled={isSubmitting}
                  onCheckedChange={setIsMulti}
                />
              )}
              <SwitchField
                name="is_active"
                size="md"
                switchSize="md"
                label={t("customers.properties.form.active")}
                description={t("customers.properties.form.active_hint")}
                checked={isActive}
                disabled={isSubmitting}
                onCheckedChange={setIsActive}
              />
            </form>
          </DialogBody>
        </DialogMain>
        <DialogActions>
          <Button
            variant="secondary"
            size="md"
            stretch="auto"
            label={t("common.cancel")}
            disabled={isSubmitting}
            onClick={onClose}
          />
          <Button
            type="submit"
            form="customer-property-form"
            variant="primary"
            size="md"
            stretch="auto"
            loading={isSubmitting}
            label={t(
              isEdit
                ? isSubmitting
                  ? "customers.form.saving"
                  : "customers.form.save"
                : isSubmitting
                  ? "customers.form.creating"
                  : "customers.properties.add"
            )}
          />
        </DialogActions>
      </DialogContent>
    </Dialog>
  );
}
