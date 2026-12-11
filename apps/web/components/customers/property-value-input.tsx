/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { observer } from "mobx-react";
// plane imports
import { InputField } from "@makeplane/propel/components/input-field";
import { SelectField } from "@makeplane/propel/components/select-field";
import { useTranslation } from "@plane/i18n";
import type { TCustomerProperty } from "@plane/types";
// hooks
import { useMember } from "@/hooks/store/use-member";
// local imports
import { isEditableProperty } from "./helpers";

type Props = {
  workspaceSlug: string;
  property: TCustomerProperty;
  values: string[];
  onChange: (values: string[]) => void;
  disabled?: boolean;
  error?: string;
};

const NONE = "__none__";

/**
 * One custom property's input on the customer form, by type: text, number, date, URL and email inputs; a yes/no
 * choice; an option picker (several for a multi-value property); and a workspace member picker for a member relation.
 * Work item relations and files are shown but set through the API.
 */
export const CustomerPropertyValueInput = observer(function CustomerPropertyValueInput(props: Props) {
  const { workspaceSlug, property, values, onChange, disabled = false, error } = props;
  const { t } = useTranslation();
  const {
    getUserDetails,
    workspace: { getWorkspaceMemberIds },
  } = useMember();
  const id = `customer-property-${property.id}`;
  const label = property.display_name;
  const errorProps = error ? { error } : {};
  const hint = property.description ?? undefined;

  if (!isEditableProperty(property)) {
    return (
      <div className="flex flex-col gap-1">
        <span className="text-body-xs-medium text-secondary">{label}</span>
        <span className="text-caption-md-regular text-tertiary">{t("customers.value.unsupported")}</span>
      </div>
    );
  }

  const single = values[0] ?? "";

  if (property.property_type === "BOOLEAN") {
    return (
      <SelectField<string>
        label={label}
        required={property.is_required}
        size="lg"
        width="auto"
        hint={hint}
        options={[
          { value: NONE, label: t("customers.value.not_set") },
          { value: "True", label: t("customers.value.yes") },
          { value: "False", label: t("customers.value.no") },
        ]}
        value={single || NONE}
        disabled={disabled}
        onValueChange={(value) => onChange(!value || value === NONE ? [] : [value])}
        {...errorProps}
      />
    );
  }

  if (
    property.property_type === "OPTION" ||
    (property.property_type === "RELATION" && property.relation_type === "USER")
  ) {
    const options =
      property.property_type === "OPTION"
        ? property.options
            .filter((option) => option.is_active)
            .map((option) => ({ value: option.id, label: option.name }))
        : getWorkspaceMemberIds(workspaceSlug).map((memberId) => ({
            value: memberId,
            label: getUserDetails(memberId)?.display_name ?? memberId,
          }));
    if (property.is_multi) {
      return (
        <SelectField<string, true>
          label={label}
          required={property.is_required}
          size="lg"
          width="auto"
          hint={hint}
          multiple
          placeholder={t("customers.value.select")}
          options={options}
          value={values}
          disabled={disabled}
          onValueChange={(next) => onChange(next ?? [])}
          {...errorProps}
        />
      );
    }
    return (
      <SelectField<string>
        label={label}
        required={property.is_required}
        size="lg"
        width="auto"
        hint={hint}
        options={[{ value: NONE, label: t("customers.value.not_set") }, ...options]}
        value={single || NONE}
        disabled={disabled}
        onValueChange={(value) => onChange(!value || value === NONE ? [] : [value])}
        {...errorProps}
      />
    );
  }

  const inputType =
    property.property_type === "DECIMAL"
      ? "number"
      : property.property_type === "DATETIME"
        ? "date"
        : property.property_type === "EMAIL"
          ? "email"
          : property.property_type === "URL"
            ? "url"
            : "text";

  // Free-text types take one value; a multi-value text takes them comma separated (trimmed when saved).
  const text = property.is_multi && property.property_type === "TEXT" ? values.join(",") : single;
  return (
    <InputField
      id={id}
      name={id}
      size="lg"
      orientation="vertical"
      label={label}
      required={property.is_required}
      hint={property.is_multi && property.property_type === "TEXT" ? t("customers.value.comma_separated") : hint}
      type={inputType}
      autoComplete="off"
      value={text}
      disabled={disabled}
      onChange={(event) => {
        const raw = event.target.value;
        if (property.is_multi && property.property_type === "TEXT") onChange(raw.split(","));
        else onChange(raw ? [raw] : []);
      }}
      {...errorProps}
    />
  );
});
