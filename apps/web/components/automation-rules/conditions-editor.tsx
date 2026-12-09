/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

// plane imports
import { Button } from "@makeplane/propel/components/button";
import { InputField } from "@makeplane/propel/components/input-field";
import { SelectField } from "@makeplane/propel/components/select-field";
import { useTranslation } from "@plane/i18n";
import type { TAutomationComparison, TAutomationTypes } from "@plane/types";
// local imports
import type { TConditionsForm, TMatch } from "./helpers";
import { formatConditionValue, labelOr, LIST_OPS, NO_VALUE_OPS, parseConditionValue } from "./helpers";

type Props = {
  value: TConditionsForm;
  onChange: (value: TConditionsForm) => void;
  conditions: TAutomationTypes["conditions"];
  /** Problems by place, as the API names them under `conditions` (`all[0].value`). */
  errors?: Record<string, string>;
  disabled?: boolean;
};

/**
 * The rule's conditions as rows joined by AND (all) or OR (any). Each row compares a field of the work item (or the
 * event) with a value. Nested groups, which only the API and MCP can write, are kept as they are and noted.
 */
export function AutomationConditionsEditor({ value, onChange, conditions, errors = {}, disabled }: Props) {
  const { t } = useTranslation();
  const fieldType = (field: string) => conditions.fields.find((f) => f.key === field)?.type ?? "text";
  const operatorsFor = (field: string) => conditions.operators[fieldType(field)] ?? [];
  const rowError = (index: number) =>
    Object.entries(errors).find(([place]) => place.startsWith(`${value.match}[${index}]`))?.[1];

  const setRows = (rows: TAutomationComparison[]) => onChange({ ...value, rows, nested: false });
  const setRow = (index: number, row: TAutomationComparison) =>
    setRows(value.rows.map((current, i) => (i === index ? row : current)));

  const addRow = () => {
    const field = conditions.fields[0]?.key ?? "priority";
    const op = operatorsFor(field)[0] ?? "eq";
    setRows([...value.rows, { field, op, value: NO_VALUE_OPS.has(op) ? undefined : "" }]);
  };

  return (
    <div className="flex flex-col gap-3">
      {value.rows.length > 1 && (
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
      {value.nested && (
        <p className="text-body-xs-regular text-tertiary">{t("automation_rules.builder.nested_conditions")}</p>
      )}
      {value.rows.length === 0 && (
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
            {!NO_VALUE_OPS.has(row.op) && (
              <InputField
                id={`condition-${index}-value`}
                name={`condition-${index}-value`}
                size="md"
                orientation="vertical"
                label={t("automation_rules.builder.value")}
                hint={
                  LIST_OPS.has(row.op)
                    ? t("automation_rules.builder.value_list_hint")
                    : type === "date"
                      ? t("automation_rules.builder.value_date_hint")
                      : undefined
                }
                value={formatConditionValue(row.value)}
                disabled={disabled}
                onChange={(event) =>
                  setRow(index, { ...row, value: parseConditionValue(row.op, type, event.target.value) })
                }
              />
            )}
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
