/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { Button } from "@makeplane/propel/components/button";
import { InputField } from "@makeplane/propel/components/input-field";
import { SelectField } from "@makeplane/propel/components/select-field";
import { useTranslation } from "@plane/i18n";
import type { TFormField, TFormFieldType } from "@plane/types";
// local imports
import { FIELD_TYPES, newField } from "./helpers";

type Props = {
  fields: TFormField[];
  onChange: (fields: TFormField[]) => void;
  disabled?: boolean;
  error?: string;
};

const MAPPINGS: Record<TFormFieldType, string[]> = {
  text: ["", "title", "description"],
  textarea: ["", "description"],
  email: ["", "email"],
  select: [""],
  checkbox: [""],
};

/**
 * The form builder: each field's label, type, whether it is required, its options (a select) and where its answer
 * goes on the work item (title, description, the sender's email, or listed in the description). Custom property
 * mappings made through the API are kept as they are.
 */
export function FormFieldsEditor({ fields, onChange, disabled, error }: Props) {
  const { t } = useTranslation();
  const update = (index: number, change: Partial<TFormField>) =>
    onChange(fields.map((field, i) => (i === index ? { ...field, ...change } : field)));
  const move = (index: number, by: number) => {
    const next = [...fields];
    const [item] = next.splice(index, 1);
    next.splice(index + by, 0, item);
    onChange(next);
  };

  return (
    <fieldset className="flex flex-col gap-3" data-testid="form-fields-editor">
      <legend className="mb-1 text-body-sm-medium text-primary">{t("intake_channels.form.fields")}</legend>
      {fields.map((field, index) => {
        const mappings = MAPPINGS[field.type].includes(field.maps_to)
          ? MAPPINGS[field.type]
          : [...MAPPINGS[field.type], field.maps_to];
        return (
          <div
            key={field.id}
            data-testid="form-field-row"
            className="flex flex-col gap-2 rounded-md border border-subtle bg-layer-1 p-3"
          >
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <InputField
                size="md"
                orientation="vertical"
                label={t("intake_channels.form.field_label")}
                value={field.label}
                disabled={disabled}
                maxLength={200}
                onChange={(event) => update(index, { label: event.target.value })}
              />
              <SelectField<string>
                label={t("intake_channels.form.field_type")}
                size="md"
                width="auto"
                options={FIELD_TYPES.map((type) => ({ value: type, label: t(`intake_channels.form.types.${type}`) }))}
                value={field.type}
                disabled={disabled}
                onValueChange={(value) => {
                  const type = (value || "text") as TFormFieldType;
                  update(index, {
                    type,
                    maps_to: MAPPINGS[type].includes(field.maps_to) ? field.maps_to : "",
                    options: type === "select" ? field.options : [],
                  });
                }}
              />
              <SelectField<string>
                label={t("intake_channels.form.maps_to")}
                size="md"
                width="auto"
                options={mappings.map((value) => ({
                  value: value || "none",
                  label: value.startsWith("property:")
                    ? t("intake_channels.form.mapping.property")
                    : t(`intake_channels.form.mapping.${value || "none"}`),
                }))}
                value={field.maps_to || "none"}
                disabled={disabled}
                onValueChange={(value) => update(index, { maps_to: !value || value === "none" ? "" : value })}
              />
              {field.type === "select" && (
                <InputField
                  size="md"
                  orientation="vertical"
                  label={t("intake_channels.form.options")}
                  placeholder={t("intake_channels.form.options_placeholder")}
                  value={field.options.join(", ")}
                  disabled={disabled}
                  onChange={(event) =>
                    update(index, {
                      options: event.target.value
                        .split(",")
                        .map((option) => option.trim())
                        .filter(Boolean),
                    })
                  }
                />
              )}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="flex items-center gap-2 text-body-xs-regular text-secondary">
                <input
                  type="checkbox"
                  checked={field.required}
                  disabled={disabled}
                  onChange={(event) => update(index, { required: event.target.checked })}
                />
                {t("intake_channels.form.required")}
              </label>
              <div className="flex gap-1">
                <Button
                  stretch="auto"
                  variant="ghost"
                  size="sm"
                  label={t("intake_channels.form.move_up")}
                  disabled={disabled || index === 0}
                  onClick={() => move(index, -1)}
                />
                <Button
                  stretch="auto"
                  variant="ghost"
                  size="sm"
                  label={t("intake_channels.form.move_down")}
                  disabled={disabled || index === fields.length - 1}
                  onClick={() => move(index, 1)}
                />
                <Button
                  stretch="auto"
                  variant="ghost"
                  size="sm"
                  label={t("intake_channels.form.remove_field")}
                  disabled={disabled}
                  onClick={() => onChange(fields.filter((_, i) => i !== index))}
                />
              </div>
            </div>
          </div>
        );
      })}
      {error && (
        <p role="alert" className="text-body-xs-regular text-danger-primary">
          {error}
        </p>
      )}
      <div>
        <Button
          stretch="auto"
          variant="secondary"
          size="sm"
          label={t("intake_channels.form.add_field")}
          disabled={disabled || fields.length >= 20}
          onClick={() => onChange([...fields, { ...newField(fields.length), id: `field_${Date.now().toString(36)}` }])}
        />
      </div>
    </fieldset>
  );
}
