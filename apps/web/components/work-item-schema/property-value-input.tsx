/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useState } from "react";
import { observer } from "mobx-react";
// plane imports
import { InputField } from "@makeplane/propel/components/input-field";
import { SelectField } from "@makeplane/propel/components/select-field";
import { TextAreaField } from "@makeplane/propel/components/text-area-field";
import { useTranslation } from "@plane/i18n";
import type { TWorkItemProperty, TWorkItemPropertyInput, TWorkItemPropertyScalar } from "@plane/types";
// hooks
import { useMember } from "@/hooks/store/use-member";
// local imports
import type { TPropertyValueError } from "./helpers";
import { isReadOnlyProperty, propertyKind } from "./helpers";

type Props = {
  workspaceSlug: string;
  property: TWorkItemProperty;
  value: TWorkItemPropertyInput;
  /** Called on every change of a choice, and when a typed value is committed (blur or Enter) with `commitOnBlur`. */
  onChange: (value: TWorkItemPropertyInput) => void;
  disabled?: boolean;
  error?: TPropertyValueError | string | null;
  /** The sidebar: no visible label (the row shows it), a compact control, and typed values saved on blur. */
  compact?: boolean;
};

const NONE = "__none__";

const asText = (value: TWorkItemPropertyInput) =>
  value === null || value === undefined || Array.isArray(value) ? "" : String(value);

/**
 * One custom property's input, by type: text (one line or a paragraph), number, date, URL and email inputs; a yes/no
 * choice; an option picker and a workspace member picker (several for a multi-value property). Read-only text and the
 * types the web app does not edit (formula, file, a work item or release relation) show their value as text.
 */
export const WorkItemPropertyValueInput = observer(function WorkItemPropertyValueInput(props: Props) {
  const { workspaceSlug, property, value, onChange, disabled = false, error, compact = false } = props;
  const { t } = useTranslation();
  const {
    getUserDetails,
    workspace: { getWorkspaceMemberIds },
  } = useMember();
  // Typed values are kept locally while editing, so the sidebar saves once per edit rather than per key.
  const [draft, setDraft] = useState(asText(value));
  useEffect(() => setDraft(asText(value)), [value]);

  const kind = propertyKind(property);
  const id = `work-item-property-${property.id}`;
  const label = compact ? undefined : property.display_name;
  const labelProps = label ? { label } : { "aria-label": property.display_name };
  const size = compact ? "md" : "lg";
  const message = error
    ? (["required", "number", "url", "email", "date", "option", "single"] as string[]).includes(error)
      ? t(`work_item_schema.value.errors.${error}`)
      : error
    : undefined;
  const errorProps = message ? { error: message } : {};
  const hint = !compact && property.description ? property.description : undefined;
  const required = !compact && property.is_required;

  if (isReadOnlyProperty(property)) {
    const shown = Array.isArray(value) ? value.join(", ") : asText(value);
    return (
      <div className="flex flex-col gap-1" data-testid={id}>
        {label && <span className="text-body-xs-medium text-secondary">{label}</span>}
        <span className="text-body-xs-regular break-words text-tertiary">
          {shown || t(kind === "unsupported" ? "work_item_schema.value.unsupported" : "work_item_schema.value.not_set")}
        </span>
      </div>
    );
  }

  if (kind === "boolean") {
    const current = value === true ? "true" : value === false ? "false" : NONE;
    return (
      <SelectField<string>
        {...labelProps}
        required={required}
        size={size}
        width="auto"
        hint={hint}
        options={[
          { value: NONE, label: t("work_item_schema.value.not_set") },
          { value: "true", label: t("work_item_schema.value.yes") },
          { value: "false", label: t("work_item_schema.value.no") },
        ]}
        value={current}
        disabled={disabled}
        onValueChange={(next) => onChange(!next || next === NONE ? null : next === "true")}
        {...errorProps}
      />
    );
  }

  if (kind === "option" || kind === "member") {
    const choices =
      kind === "option"
        ? (property.options ?? [])
            .filter((option) => option.is_active || (Array.isArray(value) ? value : [value]).includes(option.id))
            .map((option) => ({ value: option.id, label: option.name }))
        : getWorkspaceMemberIds(workspaceSlug).map((memberId) => ({
            value: memberId,
            label: getUserDetails(memberId)?.display_name ?? memberId,
          }));
    if (property.is_multi) {
      return (
        <SelectField<string, true>
          {...labelProps}
          required={required}
          size={size}
          width="auto"
          hint={hint}
          multiple
          placeholder={t("work_item_schema.value.select")}
          options={choices}
          value={(Array.isArray(value) ? value : value === null ? [] : [value]).map(String)}
          disabled={disabled}
          onValueChange={(next) => onChange(next ?? [])}
          {...errorProps}
        />
      );
    }
    return (
      <SelectField<string>
        {...labelProps}
        required={required}
        size={size}
        width="auto"
        hint={hint}
        options={[{ value: NONE, label: t("work_item_schema.value.not_set") }, ...choices]}
        value={value === null || Array.isArray(value) ? NONE : String(value)}
        disabled={disabled}
        onValueChange={(next) => onChange(!next || next === NONE ? null : next)}
        {...errorProps}
      />
    );
  }

  const commit = (raw: string) => {
    const next: TWorkItemPropertyScalar | null = raw.trim() === "" ? null : raw;
    if (next !== (asText(value) || null)) onChange(next);
  };
  const change = (raw: string) => {
    setDraft(raw);
    if (!compact) onChange(raw === "" ? null : raw);
  };

  if (kind === "paragraph") {
    return (
      <TextAreaField
        id={id}
        name={id}
        size="lg"
        {...labelProps}
        required={required}
        hint={hint}
        autoResize
        value={draft}
        disabled={disabled}
        onChange={(event) => change(event.target.value)}
        onBlur={() => compact && commit(draft)}
        {...errorProps}
      />
    );
  }

  const inputType =
    kind === "number"
      ? "number"
      : kind === "date"
        ? "date"
        : kind === "email"
          ? "email"
          : kind === "url"
            ? "url"
            : "text";
  return (
    <InputField
      id={id}
      name={id}
      size={size}
      orientation="vertical"
      {...labelProps}
      required={required}
      hint={hint}
      type={inputType}
      step={kind === "number" ? "any" : undefined}
      autoComplete="off"
      spellCheck={kind === "text"}
      placeholder={compact ? t("work_item_schema.value.empty") : undefined}
      value={draft}
      disabled={disabled}
      onChange={(event) => change(event.target.value)}
      onBlur={() => compact && commit(draft)}
      onKeyDown={(event) => {
        if (compact && event.key === "Enter") {
          event.preventDefault();
          commit(draft);
        }
      }}
      {...errorProps}
    />
  );
});
