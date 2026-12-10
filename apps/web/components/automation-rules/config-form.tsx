/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

// plane imports
import { CheckboxField } from "@makeplane/propel/components/checkbox-field";
import { InputField } from "@makeplane/propel/components/input-field";
import { SelectField } from "@makeplane/propel/components/select-field";
import { TextAreaField } from "@makeplane/propel/components/text-area-field";
import { useTranslation } from "@plane/i18n";
import type { TAutomationSchema } from "@plane/types";
// local imports
import { labelOr, oneOfKeys } from "./helpers";

export type TOption = { value: string; label: string };

/** What the pickers offer: the project's states, labels and members, and the workspace's people, channels and
 * projects. */
export type TPickerOptions = {
  states: TOption[];
  labels: TOption[];
  members: TOption[];
  workspaceMembers: TOption[];
  channels: TOption[];
  projects: TOption[];
};

export const EMPTY_OPTIONS: TPickerOptions = {
  states: [],
  labels: [],
  members: [],
  workspaceMembers: [],
  channels: [],
  projects: [],
};

const NONE = "__none__";

/** Which picker a config key gets, by name; anything else is rendered from its schema type. */
const PICKERS: Record<string, keyof TPickerOptions> = {
  state_id: "states",
  from_state_id: "states",
  to_state_id: "states",
  label_id: "labels",
  label_ids: "labels",
  assignee_id: "members",
  user_ids: "members",
  assignee_ids: "members",
  user_id: "workspaceMembers",
  channel_id: "channels",
  project_id: "projects",
};

const MULTILINE = new Set(["text", "description"]);
/** The schema pattern of a `YYYY-MM-DD` date, shown as a date input. */
const DATE_PATTERN = "^\\d{4}-\\d{2}-\\d{2}$";

type Props = {
  /** For ids and labels: `trigger` or `action-2`. */
  idPrefix: string;
  schema: TAutomationSchema;
  value: Record<string, unknown>;
  onChange: (value: Record<string, unknown>) => void;
  options: TPickerOptions;
  /** Problems by key, as the API names them under this config (`state_id`, `label_ids[1]`, or "" for the whole). */
  errors?: Record<string, string>;
  disabled?: boolean;
};

/** A trigger's or an action's config, as fields generated from its JSON schema, with pickers for the ids it names. */
export function AutomationConfigForm({ idPrefix, schema, value, onChange, options, errors = {}, disabled }: Props) {
  const { t } = useTranslation();
  const alternatives = oneOfKeys(schema);
  const chosen = alternatives.find((key) => key in value) ?? alternatives[0];
  const keys = Object.keys(schema.properties ?? {}).filter((key) => !alternatives.includes(key) || key === chosen);
  const required = new Set([...(schema.required ?? []), ...(chosen ? [chosen] : [])]);
  const fieldLabel = (key: string) => labelOr(t, `automation_rules.fields.${key}`, key.replaceAll("_", " "));
  const errorFor = (key: string) =>
    Object.entries(errors).find(
      ([place]) => place === key || place.startsWith(`${key}[`) || place.startsWith(`${key}.`)
    )?.[1];

  const set = (key: string, next: unknown) => {
    const updated = { ...value };
    if (next === undefined || next === "") delete updated[key];
    else updated[key] = next;
    onChange(updated);
  };

  const chooseAlternative = (key: string) => {
    const updated = { ...value };
    for (const other of alternatives) delete updated[other];
    const property = schema.properties?.[key];
    if (property?.enum?.length) updated[key] = property.enum[0];
    else if (property?.const !== undefined) updated[key] = property.const;
    onChange(updated);
  };

  const renderField = (key: string) => {
    const property = schema.properties?.[key] ?? {};
    const id = `${idPrefix}-${key}`;
    const label = fieldLabel(key);
    const error = errorFor(key);
    const picker = PICKERS[key];
    const current = value[key];

    if (picker && property.type === "array") {
      const selected = new Set(Array.isArray(current) ? current.map(String) : []);
      const choices = options[picker];
      return (
        <fieldset key={key} className="flex flex-col gap-1" disabled={disabled}>
          <legend className="text-body-xs-medium text-secondary">{label}</legend>
          {choices.length === 0 && (
            <p className="text-body-xs-regular text-tertiary">{t("automation_rules.builder.nothing_to_pick")}</p>
          )}
          {choices.map((choice) => (
            <CheckboxField
              key={choice.value}
              size="md"
              label={choice.label}
              checked={selected.has(choice.value)}
              disabled={disabled}
              onCheckedChange={(checked) => {
                const next = new Set(selected);
                if (checked) next.add(choice.value);
                else next.delete(choice.value);
                set(key, [...next]);
              }}
            />
          ))}
          {error && <p className="text-body-xs-regular text-danger-primary">{error}</p>}
        </fieldset>
      );
    }
    if (picker && options[picker].length > 0) {
      const choices = options[picker];
      return (
        <div key={key} className="flex flex-col gap-1">
          <SelectField<string>
            label={label}
            size="lg"
            width="auto"
            options={[
              ...(required.has(key) ? [] : [{ value: NONE, label: t("automation_rules.builder.any") }]),
              ...choices,
            ]}
            value={typeof current === "string" && current ? current : required.has(key) ? "" : NONE}
            placeholder={t("automation_rules.builder.choose")}
            onValueChange={(next) => set(key, next === NONE ? undefined : (next ?? undefined))}
            disabled={disabled}
          />
          {error && <p className="text-body-xs-regular text-danger-primary">{error}</p>}
        </div>
      );
    }
    if (property.enum?.length) {
      return (
        <div key={key} className="flex flex-col gap-1">
          <SelectField<string>
            label={label}
            size="lg"
            width="auto"
            options={[
              ...(required.has(key) ? [] : [{ value: NONE, label: t("automation_rules.builder.any") }]),
              ...property.enum.map((option) => ({
                value: option,
                label: labelOr(t, `automation_rules.values.${option}`, option.replaceAll("_", " ")),
              })),
            ]}
            value={typeof current === "string" ? current : required.has(key) ? property.enum[0] : NONE}
            onValueChange={(next) => set(key, next === NONE ? undefined : (next ?? undefined))}
            disabled={disabled}
          />
          {error && <p className="text-body-xs-regular text-danger-primary">{error}</p>}
        </div>
      );
    }
    if (property.type === "boolean" || property.const !== undefined) {
      return (
        <div key={key} className="flex flex-col gap-1">
          <CheckboxField
            size="md"
            label={label}
            checked={current === true}
            disabled={disabled}
            onCheckedChange={(checked) =>
              set(key, property.const !== undefined ? (checked ? property.const : undefined) : checked)
            }
          />
          {error && <p className="text-body-xs-regular text-danger-primary">{error}</p>}
        </div>
      );
    }
    if (property.type === "integer") {
      return (
        <InputField
          key={key}
          id={id}
          name={key}
          type="number"
          size="lg"
          orientation="vertical"
          label={label}
          value={typeof current === "number" ? String(current) : ""}
          disabled={disabled}
          {...(error ? { error } : {})}
          onChange={(event) => set(key, event.target.value === "" ? undefined : Number(event.target.value))}
        />
      );
    }
    if (MULTILINE.has(key)) {
      return (
        <TextAreaField
          key={key}
          id={id}
          name={key}
          size="lg"
          resize="none"
          autoResize
          maxRows={8}
          label={label}
          hint={t("automation_rules.builder.variables_hint", {
            example: "{{work_item.key}}, {{work_item.name}}, {{actor.name}}",
          })}
          value={typeof current === "string" ? current : ""}
          disabled={disabled}
          {...(error ? { error } : {})}
          onChange={(event) => set(key, event.target.value)}
        />
      );
    }
    return (
      <InputField
        key={key}
        id={id}
        name={key}
        type={key === "secret" ? "password" : property.pattern === DATE_PATTERN ? "date" : "text"}
        size="lg"
        orientation="vertical"
        label={label}
        autoComplete="off"
        spellCheck={false}
        {...(key === "secret" && value.has_secret ? { placeholder: t("automation_rules.builder.secret_kept") } : {})}
        value={typeof current === "string" ? current : ""}
        disabled={disabled}
        {...(error ? { error } : {})}
        onChange={(event) => set(key, event.target.value)}
      />
    );
  };

  return (
    <div className="flex flex-col gap-3">
      {alternatives.length > 1 && (
        <SelectField<string>
          label={t("automation_rules.builder.mode")}
          size="lg"
          width="auto"
          options={alternatives.map((key) => ({ value: key, label: fieldLabel(key) }))}
          value={chosen}
          onValueChange={(next) => next && chooseAlternative(next)}
          disabled={disabled}
        />
      )}
      {keys.map(renderField)}
      {errors[""] && <p className="text-body-xs-regular text-danger-primary">{errors[""]}</p>}
    </div>
  );
}
