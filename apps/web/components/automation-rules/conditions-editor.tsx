/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

// plane imports
import { Button } from "@makeplane/propel/components/button";
import { CheckboxField } from "@makeplane/propel/components/checkbox-field";
import { InputField } from "@makeplane/propel/components/input-field";
import { SelectField } from "@makeplane/propel/components/select-field";
import { useTranslation } from "@plane/i18n";
import type { TAutomationComparison, TAutomationTypes } from "@plane/types";
// local imports
import type { TOption, TPickerOptions } from "./config-form";
import { EMPTY_OPTIONS } from "./config-form";
import type { TConditionsForm, TMatch } from "./helpers";
import { formatConditionValue, labelOr, LIST_OPS, NO_VALUE_OPS, parseConditionValue } from "./helpers";

type Props = {
  value: TConditionsForm;
  onChange: (value: TConditionsForm) => void;
  conditions: TAutomationTypes["conditions"];
  /** Problems by place, as the API names them under `conditions` (`all[0].value`). */
  errors?: Record<string, string>;
  /** The project's states, labels and people, offered for the fields that hold their ids. */
  options?: TPickerOptions;
  disabled?: boolean;
};

const PRIORITIES = ["none", "low", "medium", "high", "urgent"];
const STATE_GROUPS = ["backlog", "unstarted", "started", "completed", "cancelled", "triage"];

/** Which picker a condition field's values come from; any other field is typed in. */
const FIELD_PICKERS: Record<string, keyof TPickerOptions> = {
  state_id: "states",
  label_ids: "labels",
  assignee_ids: "members",
  created_by_id: "members",
  "event.actor_id": "workspaceMembers",
};

/**
 * The rule's conditions as rows joined by AND (all) or OR (any). Each row compares a field of the work item (or the
 * event) with a value. Nested groups, which only the API and MCP can write, are kept as they are and noted.
 */
export function AutomationConditionsEditor({
  value,
  onChange,
  conditions,
  errors = {},
  options = EMPTY_OPTIONS,
  disabled,
}: Props) {
  const { t } = useTranslation();
  const groups = value.groups ?? [];
  /** The values a field can take, when they are known; null for a typed-in value. */
  const choicesFor = (field: string, type: string): TOption[] | null => {
    if (type === "priority")
      return PRIORITIES.map((v) => ({ value: v, label: labelOr(t, `automation_rules.values.${v}`, v) }));
    if (field === "state_group")
      return STATE_GROUPS.map((v) => ({ value: v, label: labelOr(t, `automation_rules.values.${v}`, v) }));
    if (type === "bool")
      return [
        { value: "true", label: t("automation_rules.builder.yes") },
        { value: "false", label: t("automation_rules.builder.no") },
      ];
    const picker = FIELD_PICKERS[field];
    return picker && options[picker].length > 0 ? options[picker] : null;
  };
  const fieldType = (field: string) => conditions.fields.find((f) => f.key === field)?.type ?? "text";
  const operatorsFor = (field: string) => conditions.operators[fieldType(field)] ?? [];
  const rowError = (index: number) =>
    Object.entries(errors).find(([place]) => place.startsWith(`${value.match}[${index}]`))?.[1];

  // Nested groups stay as they are whatever happens to the rows.
  const setRows = (rows: TAutomationComparison[]) => onChange({ ...value, rows, groups });
  const setRow = (index: number, row: TAutomationComparison) =>
    setRows(value.rows.map((current, i) => (i === index ? row : current)));

  const addRow = () => {
    const field = conditions.fields[0]?.key ?? "priority";
    const op = operatorsFor(field)[0] ?? "eq";
    setRows([...value.rows, { field, op, value: NO_VALUE_OPS.has(op) ? undefined : "" }]);
  };

  const renderValue = (row: TAutomationComparison, index: number, type: string) => {
    const choices = choicesFor(row.field, type);
    const label = t("automation_rules.builder.value");
    if (choices && LIST_OPS.has(row.op)) {
      const selected = new Set(Array.isArray(row.value) ? row.value.map(String) : []);
      return (
        <fieldset className="flex flex-col gap-1" disabled={disabled}>
          <legend className="text-body-xs-medium text-secondary">{label}</legend>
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
                setRow(index, { ...row, value: [...next] });
              }}
            />
          ))}
        </fieldset>
      );
    }
    if (choices) {
      const current = formatConditionValue(row.value);
      return (
        <SelectField<string>
          label={label}
          size="md"
          width="auto"
          // A value the pickers do not know (an id of something since deleted) stays choosable.
          options={
            current && !choices.some((choice) => choice.value === current)
              ? [...choices, { value: current, label: current }]
              : choices
          }
          value={current}
          placeholder={t("automation_rules.builder.choose")}
          onValueChange={(next) => next && setRow(index, { ...row, value: parseConditionValue(row.op, type, next) })}
          disabled={disabled}
        />
      );
    }
    return (
      <InputField
        id={`condition-${index}-value`}
        name={`condition-${index}-value`}
        size="md"
        orientation="vertical"
        label={label}
        hint={
          LIST_OPS.has(row.op)
            ? t("automation_rules.builder.value_list_hint")
            : type === "date"
              ? t("automation_rules.builder.value_date_hint")
              : undefined
        }
        value={formatConditionValue(row.value)}
        disabled={disabled}
        onChange={(event) => setRow(index, { ...row, value: parseConditionValue(row.op, type, event.target.value) })}
      />
    );
  };

  return (
    <div className="flex flex-col gap-3">
      {value.rows.length + groups.length > 1 && (
        <SelectField<TMatch>
          label={t("automation_rules.builder.match")}
          size="lg"
          width="auto"
          options={[
            { value: "all", label: t("automation_rules.builder.match_all") },
            { value: "any", label: t("automation_rules.builder.match_any") },
          ]}
          value={value.match}
          onValueChange={(match) => match && onChange({ ...value, match })}
          disabled={disabled}
        />
      )}
      {groups.length > 0 && (
        <p data-testid="nested-conditions" className="text-body-xs-regular text-tertiary">
          {t("automation_rules.builder.nested_conditions", { count: groups.length })}
        </p>
      )}
      {value.rows.length === 0 && groups.length === 0 && (
        <p className="text-body-xs-regular text-tertiary">{t("automation_rules.builder.no_conditions")}</p>
      )}
      {value.rows.map((row, index) => {
        const type = fieldType(row.field);
        const error = rowError(index);
        return (
          <div
            key={index}
            data-testid="condition-row"
            className="flex flex-wrap items-end gap-2 rounded-md border border-subtle p-2"
          >
            <SelectField<string>
              label={t("automation_rules.builder.field")}
              size="md"
              width="auto"
              options={conditions.fields.map((field) => ({
                value: field.key,
                label: labelOr(t, `automation_rules.condition_fields.${field.key.replaceAll(".", "_")}`, field.key),
              }))}
              value={row.field}
              onValueChange={(field) => {
                if (!field) return;
                const op = operatorsFor(field).includes(row.op) ? row.op : (operatorsFor(field)[0] ?? "eq");
                setRow(index, { field, op, value: NO_VALUE_OPS.has(op) ? undefined : "" });
              }}
              disabled={disabled}
            />
            <SelectField<string>
              label={t("automation_rules.builder.operator")}
              size="md"
              width="auto"
              options={operatorsFor(row.field).map((op) => ({
                value: op,
                label: labelOr(t, `automation_rules.operators.${op}`, op.replaceAll("_", " ")),
              }))}
              value={row.op}
              onValueChange={(op) => {
                if (!op) return;
                setRow(index, {
                  ...row,
                  op,
                  value: NO_VALUE_OPS.has(op)
                    ? undefined
                    : parseConditionValue(op, type, formatConditionValue(row.value)),
                });
              }}
              disabled={disabled}
            />
            {!NO_VALUE_OPS.has(row.op) && renderValue(row, index, type)}
            <Button
              variant="secondary"
              size="md"
              stretch="auto"
              label={t("automation_rules.builder.remove")}
              disabled={disabled}
              onClick={() => setRows(value.rows.filter((_, i) => i !== index))}
            />
            {error && <p className="w-full text-body-xs-regular text-danger-primary">{error}</p>}
          </div>
        );
      })}
      <div>
        <Button
          variant="secondary"
          size="md"
          stretch="auto"
          label={t("automation_rules.builder.add_condition")}
          disabled={disabled || value.rows.length >= conditions.max_comparisons}
          onClick={addRow}
        />
      </div>
    </div>
  );
}
