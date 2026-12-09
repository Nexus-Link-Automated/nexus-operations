/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { AutomationServiceError } from "@plane/services";
import type {
  TAutomationAction,
  TAutomationComparison,
  TAutomationCondition,
  TAutomationConditionGroup,
  TAutomationRule,
  TAutomationRuleWrite,
  TAutomationRunStatus,
  TAutomationSchema,
} from "@plane/types";

type TTranslate = (key: string, params?: Record<string, unknown>) => string;

/** A translated label, or `fallback` (the API's English label) for a key the locale files do not have. */
export const labelOr = (t: TTranslate, key: string, fallback: string): string => {
  const value = t(key);
  return value && value !== key ? value : fallback;
};

const REFUSAL_CODES = new Set(["AGENT_SESSION_NOT_ALLOWED", "RULE_RATE_LIMITED", "RULE_NOT_RUNNABLE"]);

/** What to tell the user about a failed automation request. */
export const automationErrorMessage = (t: TTranslate, error: unknown): string => {
  if (error instanceof AutomationServiceError) {
    if (error.code && REFUSAL_CODES.has(error.code)) return t(`automation_rules.errors.${error.code}`);
    if (error.code === "INVALID_RULE") return t("automation_rules.errors.INVALID_RULE");
    if (error.status === 403) return t("automation_rules.errors.forbidden");
    if (error.message && error.status) return error.message;
  }
  return t("automation_rules.errors.generic");
};

/** An invalid rule's problems by place (`actions[0].config.state_id`), or {}. */
export const automationFieldErrors = (error: unknown): Record<string, string> =>
  error instanceof AutomationServiceError ? error.fieldErrors : {};

export type TBadgeVariant = "neutral" | "success" | "warning" | "danger";

export const RUN_STATUS_VARIANT: Record<TAutomationRunStatus, TBadgeVariant> = {
  queued: "neutral",
  running: "neutral",
  not_matched: "neutral",
  succeeded: "success",
  failed: "danger",
  skipped: "warning",
};

// --------------------------------------------------------------------------- conditions

export type TMatch = "all" | "any";

export type TConditionsForm = {
  match: TMatch;
  rows: TAutomationComparison[];
  /** Nested groups the row editor cannot show; kept as they are unless the rows are edited. */
  nested: boolean;
};

const isGroup = (
  node: TAutomationCondition
): node is { all: TAutomationCondition[] } | { any: TAutomationCondition[] } =>
  !!node && typeof node === "object" && ("all" in node || "any" in node);

/** A top-level group as rows; `nested` when it holds groups of its own. */
export const conditionsToForm = (conditions: TAutomationConditionGroup | null | undefined): TConditionsForm => {
  if (!conditions || !isGroup(conditions)) return { match: "all", rows: [], nested: false };
  const match: TMatch = "any" in conditions ? "any" : "all";
  const items = ("any" in conditions ? conditions.any : conditions.all) ?? [];
  const nested = items.some(isGroup);
  return { match, rows: items.filter((item): item is TAutomationComparison => !isGroup(item)), nested };
};

export const conditionsFromForm = (form: TConditionsForm): TAutomationConditionGroup =>
  form.rows.length === 0 ? {} : form.match === "any" ? { any: form.rows } : { all: form.rows };

/** Operators that take no value. */
export const NO_VALUE_OPS = new Set(["is_empty", "is_not_empty"]);
/** Operators that take a list (entered comma-separated). */
export const LIST_OPS = new Set(["in", "not_in", "contains_any", "contains_all"]);

/** A row's value as the API wants it, from what was typed. */
export const parseConditionValue = (op: string, fieldType: string, text: string): unknown => {
  if (NO_VALUE_OPS.has(op)) return undefined;
  if (LIST_OPS.has(op))
    return text
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean);
  if (fieldType === "bool") return text === "true";
  return text.trim();
};

/** A row's value as text in the editor. */
export const formatConditionValue = (value: unknown): string => {
  if (value === undefined || value === null) return "";
  if (Array.isArray(value)) return value.join(", ");
  return String(value);
};

// --------------------------------------------------------------------------- config schemas

/** The alternatives of a `oneOf` schema, as the key each one requires (`state_id` or `state_group`). */
export const oneOfKeys = (schema: TAutomationSchema | undefined): string[] =>
  (schema?.oneOf ?? []).map((branch) => branch.required?.[0]).filter((key): key is string => !!key);

/** A config with the values a new action or trigger starts from: each required enum's first value. */
export const defaultConfig = (schema: TAutomationSchema | undefined): Record<string, unknown> => {
  const config: Record<string, unknown> = {};
  for (const key of schema?.required ?? []) {
    const property = schema?.properties?.[key];
    if (property?.enum?.length) config[key] = property.enum[0];
  }
  const [first] = oneOfKeys(schema);
  if (first && !(first in config)) {
    const property = schema?.properties?.[first];
    if (property?.enum?.length) config[first] = property.enum[0];
    else if (property?.const !== undefined) config[first] = property.const;
  }
  return config;
};

/** The config without empty values, which the API would refuse as the wrong type. */
export const cleanConfig = (config: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(config).filter(([, value]) => value !== undefined && value !== null && value !== "")
  );

// --------------------------------------------------------------------------- the builder's form

export type TRuleForm = {
  name: string;
  description: string;
  enabled: boolean;
  trigger_type: string;
  trigger_config: Record<string, unknown>;
  conditions: TConditionsForm;
  actions: TAutomationAction[];
  run_on_automation_events: boolean;
  max_runs_per_hour: number;
};

export const emptyRuleForm = (): TRuleForm => ({
  name: "",
  description: "",
  enabled: true,
  trigger_type: "",
  trigger_config: {},
  conditions: { match: "all", rows: [], nested: false },
  actions: [],
  run_on_automation_events: false,
  max_runs_per_hour: 60,
});

export const ruleToForm = (rule: TAutomationRule): TRuleForm => ({
  name: rule.name,
  description: rule.description,
  enabled: rule.enabled,
  trigger_type: rule.trigger_type,
  trigger_config: { ...rule.trigger_config },
  conditions: conditionsToForm(rule.conditions),
  // A webhook shows `has_secret` for a secret it keeps; the API ignores it when sent back.
  actions: rule.actions.map((action) => ({ type: action.type, config: { ...action.config } })),
  run_on_automation_events: rule.run_on_automation_events,
  max_runs_per_hour: rule.max_runs_per_hour,
});

/** What to send. `original` keeps nested condition groups the rows could not show, unless the rows changed. */
export const formToWrite = (form: TRuleForm, original?: TAutomationRule): TAutomationRuleWrite => {
  const untouched =
    original &&
    form.conditions.nested &&
    JSON.stringify(conditionsToForm(original.conditions)) === JSON.stringify(form.conditions);
  return {
    name: form.name.trim(),
    description: form.description,
    enabled: form.enabled,
    trigger_type: form.trigger_type,
    trigger_config: cleanConfig(form.trigger_config),
    conditions: untouched ? original.conditions : conditionsFromForm(form.conditions),
    actions: form.actions.map((action) => ({ type: action.type, config: cleanConfig(action.config) })),
    run_on_automation_events: form.run_on_automation_events,
    max_runs_per_hour: form.max_runs_per_hour,
  };
};

/** Whether `text` is a work item id rather than a key such as APP-12. */
export const isUuid = (text: string) =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(text.trim());

/** `APP-12` → `["APP", "12"]`, or null. */
export const parseWorkItemKey = (text: string): [string, string] | null => {
  const match = /^([A-Za-z0-9]+)-(\d+)$/.exec(text.trim());
  return match ? [match[1].toUpperCase(), match[2]] : null;
};
