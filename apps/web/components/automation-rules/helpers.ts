/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { AutomationServiceError } from "@plane/services";
import type {
  TAutomationAction,
  TAutomationActionResult,
  TAutomationActionTypeInfo,
  TAutomationAgentTaskDetail,
  TAutomationComparison,
  TAutomationCondition,
  TAutomationConditionGroup,
  TAutomationRecipe,
  TAutomationRule,
  TAutomationRuleWrite,
  TAutomationRunStatus,
  TAutomationSchema,
  TAutomationTypes,
} from "@plane/types";

type TTranslate = (key: string, params?: Record<string, unknown>) => string;

/** A translated label, or `fallback` (the API's English label) for a key the locale files do not have. */
export const labelOr = (t: TTranslate, key: string, fallback: string): string => {
  const value = t(key);
  return value && value !== key ? value : fallback;
};

/** A problem with what the user typed to pick a work item; its message is already translated. */
export class AutomationInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AutomationInputError";
  }
}

const REFUSAL_CODES = new Set([
  "AGENT_SESSION_NOT_ALLOWED",
  "RULE_RATE_LIMITED",
  "RULE_NOT_RUNNABLE",
  "RULE_RUN_NOT_ALLOWED",
]);

/** What to tell the user about a failed automation request. */
export const automationErrorMessage = (t: TTranslate, error: unknown): string => {
  if (error instanceof AutomationInputError) return error.message;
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

/**
 * Text from a run log cut to `max` characters. Logged values (a work item's description, a comment) can be long;
 * they are shown as plain text, never as HTML.
 */
export const clip = (text: string, max = 300): string => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

// --------------------------------------------------------------------------- run rights

type TActionInfo = Pick<TAutomationActionTypeInfo, "key" | "sensitive" | "acts_as_owner">;

/**
 * Whether an action type acts with the rule owner's rights (`acts_as_owner` in the types; an API that does not serve
 * it yet means the coding job action, the one that does).
 */
export const actsAsOwner = (info: TActionInfo | undefined): boolean =>
  !!info && (info.acts_as_owner ?? info.key === "start_coding_job");

const actionInfos = (rule: Pick<TAutomationRule, "actions">, types: Pick<TAutomationTypes, "actions"> | undefined) =>
  rule.actions.map((action) => types?.actions.find((item) => item.key === action.type));

/** Whether the rule has an action that runs with its owner's rights (so the owner changes when it is changed). */
export const ruleActsAsOwner = (
  rule: Pick<TAutomationRule, "actions">,
  types: Pick<TAutomationTypes, "actions"> | undefined
): boolean => actionInfos(rule, types).some(actsAsOwner);

/**
 * Whether this person may run the rule by hand, as the API decides it: a rule that starts a coding job or calls a
 * webhook only by its owner or those who manage rules (`RULE_RUN_NOT_ALLOWED`); any other rule by every member.
 * Dry runs stay open to all members.
 */
export const canRunByHand = (
  rule: Pick<TAutomationRule, "actions" | "owner">,
  types: Pick<TAutomationTypes, "actions"> | undefined,
  { canManage, userId }: { canManage: boolean; userId: string | undefined }
): boolean => {
  if (canManage || (!!userId && rule.owner === userId)) return true;
  return !actionInfos(rule, types).some((info) => actsAsOwner(info) || !!info?.sensitive);
};

export type TBadgeVariant = "neutral" | "success" | "warning" | "danger";

export const RUN_STATUS_VARIANT: Record<TAutomationRunStatus, TBadgeVariant> = {
  queued: "neutral",
  running: "neutral",
  waiting: "neutral",
  not_matched: "neutral",
  succeeded: "success",
  failed: "danger",
  skipped: "warning",
};

/** Whether an action, set up as `config`, acts on the run's work item (always, or only with some settings). */
export const actionNeedsWorkItem = (
  info: Pick<TAutomationActionTypeInfo, "needs_work_item" | "needs_work_item_when"> | undefined,
  config: Record<string, unknown> | undefined
): boolean => {
  if (!info) return false;
  if (info.needs_work_item) return true;
  const when = info.needs_work_item_when;
  return !!when && Object.entries(when).every(([key, value]) => config?.[key] === value);
};

// --------------------------------------------------------------------------- agent tasks

export const AGENT_TASK = "run_agent_task";

/** A run_agent_task's state in the run log (its action result's `detail`), or null for any other action. */
export const agentTaskDetail = (result: TAutomationActionResult): TAutomationAgentTaskDetail | null => {
  if (result.type !== AGENT_TASK) return null;
  const detail = result.detail as Partial<TAutomationAgentTaskDetail> | undefined;
  return detail && typeof detail.agent_task_id === "string" ? (detail as TAutomationAgentTaskDetail) : null;
};

export const AGENT_TASK_STATUS_VARIANT: Record<TAutomationAgentTaskDetail["status"], TBadgeVariant> = {
  queued: "neutral",
  running: "neutral",
  succeeded: "success",
  failed: "danger",
  timed_out: "danger",
};

/** Config keys required only when another key has a value; the API checks them too. */
const REQUIRED_WHEN: Record<string, Record<string, Record<string, unknown>>> = {
  [AGENT_TASK]: { channel_id: { output: "channel" } },
};

/** A new rule's form, filled from a recipe; what only the user can choose (`to_fill`) is left empty. */
export const recipeToForm = (recipe: TAutomationRecipe): TRuleForm => ({
  ...emptyRuleForm(),
  name: recipe.rule.name,
  description: recipe.description,
  trigger_type: recipe.rule.trigger_type,
  trigger_config: { ...recipe.rule.trigger_config },
  conditions: conditionsToForm(recipe.rule.conditions),
  actions: recipe.rule.actions.map((action) => ({ type: action.type, config: { ...action.config } })),
});

// --------------------------------------------------------------------------- conditions

export type TMatch = "all" | "any";

export type TConditionsForm = {
  match: TMatch;
  rows: TAutomationComparison[];
  /**
   * Nested groups (`{"any": [...]}` inside the top-level group) that the row editor cannot show. Only the API and
   * MCP write them; the builder keeps them as they are, after the rows, whatever else changes.
   */
  groups: TAutomationCondition[];
};

const isGroup = (
  node: TAutomationCondition
): node is { all: TAutomationCondition[] } | { any: TAutomationCondition[] } =>
  !!node && typeof node === "object" && ("all" in node || "any" in node);

const isComparison = (node: unknown): node is TAutomationComparison =>
  !!node && typeof node === "object" && "field" in node;

/** The top-level group as rows (comparisons) and groups (kept as they are). A lone comparison is one row. */
export const conditionsToForm = (conditions: TAutomationConditionGroup | null | undefined): TConditionsForm => {
  if (isComparison(conditions)) return { match: "all", rows: [conditions], groups: [] };
  if (!conditions || !isGroup(conditions)) return { match: "all", rows: [], groups: [] };
  const match: TMatch = "any" in conditions ? "any" : "all";
  const items = ("any" in conditions ? conditions.any : conditions.all) ?? [];
  return {
    match,
    rows: items.filter((item): item is TAutomationComparison => !isGroup(item)),
    groups: items.filter(isGroup),
  };
};

/** The rows, then the kept groups, joined by AND or OR; `{}` when there are none. */
export const conditionsFromForm = (form: TConditionsForm): TAutomationConditionGroup => {
  const items: TAutomationCondition[] = [...form.rows, ...(form.groups ?? [])];
  if (items.length === 0) return {};
  return form.match === "any" ? { any: items } : { all: items };
};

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
  conditions: { match: "all", rows: [], groups: [] },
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

/**
 * What to send. Nested condition groups always go back (after the rows); when the conditions were not touched at all,
 * `original`'s are sent exactly as they were, in their order.
 */
export const formToWrite = (form: TRuleForm, original?: TAutomationRule): TAutomationRuleWrite => {
  const untouched =
    !!original && JSON.stringify(conditionsToForm(original.conditions)) === JSON.stringify(form.conditions);
  return {
    name: form.name.trim(),
    description: form.description,
    enabled: form.enabled,
    trigger_type: form.trigger_type,
    trigger_config: cleanConfig(form.trigger_config),
    conditions: original && untouched ? original.conditions : conditionsFromForm(form.conditions),
    actions: form.actions.map((action) => ({ type: action.type, config: cleanConfig(action.config) })),
    run_on_automation_events: form.run_on_automation_events,
    max_runs_per_hour: form.max_runs_per_hour,
  };
};

// --------------------------------------------------------------------------- checks before sending

const isBlank = (value: unknown) =>
  value === undefined || value === null || (typeof value === "string" && value.trim() === "");

const DATE_VALUE = /^(\d{4}-\d{2}-\d{2}|today([+-]\d{1,4})?)$/i;

const matches = (pattern: string, value: string) => {
  try {
    return new RegExp(pattern).test(value);
  } catch {
    return true; // a pattern JavaScript cannot read is left to the API
  }
};

/**
 * What is wrong with a trigger's or action's config against its JSON schema, by key (as the API names them): missing
 * required values, no alternative of a `oneOf` chosen, and strings, numbers and lists out of bounds. The API checks
 * the rest (that ids belong to the project, cron syntax, ...).
 */
export const validateConfig = (
  t: TTranslate,
  schema: TAutomationSchema | undefined,
  config: Record<string, unknown>
): Record<string, string> => {
  const errors: Record<string, string> = {};
  const required = t("automation_rules.builder.required");
  const alternatives = oneOfKeys(schema);
  if (alternatives.length > 0 && alternatives.every((key) => isBlank(config[key]))) {
    errors[alternatives.find((key) => key in config) ?? alternatives[0]] = required;
  }
  for (const key of schema?.required ?? []) {
    if (isBlank(config[key])) errors[key] = required;
  }
  for (const [key, value] of Object.entries(config)) {
    const property = schema?.properties?.[key];
    if (!property || isBlank(value) || errors[key]) continue;
    if (typeof value === "string") {
      if (property.minLength !== undefined && value.length < property.minLength)
        errors[key] = t("automation_rules.builder.too_short", { min: property.minLength });
      else if (property.maxLength !== undefined && value.length > property.maxLength)
        errors[key] = t("automation_rules.builder.too_long", { max: property.maxLength });
      else if (property.pattern && !matches(property.pattern, value))
        errors[key] = t("automation_rules.builder.bad_format");
    } else if (property.type === "integer") {
      const number = value as number;
      if (
        !Number.isInteger(number) ||
        (property.minimum !== undefined && number < property.minimum) ||
        (property.maximum !== undefined && number > property.maximum)
      )
        errors[key] = t("automation_rules.builder.out_of_range", {
          min: property.minimum ?? 0,
          max: property.maximum ?? Number.MAX_SAFE_INTEGER,
        });
    } else if (Array.isArray(value) && property.maxItems !== undefined && value.length > property.maxItems) {
      errors[key] = t("automation_rules.builder.too_many", { max: property.maxItems });
    }
  }
  return errors;
};

const prefixed = (prefix: string, errors: Record<string, string>) =>
  Object.fromEntries(Object.entries(errors).map(([key, message]) => [`${prefix}.${key}`, message]));

export const MAX_RUNS_PER_HOUR = { min: 1, max: 1000 };

/**
 * The problems the builder can find before saving, keyed as the API keys them (`name`, `trigger_config.cron`,
 * `conditions.all[0].value`, `actions[1].config.text`, ...), so each shows next to its field. Empty when the form
 * may be sent.
 */
export const validateRuleForm = (
  t: TTranslate,
  form: TRuleForm,
  types: Pick<TAutomationTypes, "triggers" | "actions" | "conditions">
): Record<string, string> => {
  const errors: Record<string, string> = {};
  const required = t("automation_rules.builder.required");
  if (!form.name.trim()) errors.name = t("automation_rules.builder.name_required");
  else if (form.name.trim().length > 255) errors.name = t("automation_rules.builder.too_long", { max: 255 });

  const trigger = types.triggers.find((item) => item.key === form.trigger_type);
  if (!trigger) errors.trigger_type = required;
  else Object.assign(errors, prefixed("trigger_config", validateConfig(t, trigger.config_schema, form.trigger_config)));

  form.conditions.rows.forEach((row, index) => {
    const where = `conditions.${form.conditions.match}[${index}].value`;
    if (NO_VALUE_OPS.has(row.op)) return;
    const type = types.conditions.fields.find((field) => field.key === row.field)?.type;
    const values = Array.isArray(row.value) ? row.value : [row.value];
    if (values.length === 0 || values.some(isBlank)) errors[where] = required;
    else if (type === "date" && values.some((value) => !DATE_VALUE.test(String(value).trim())))
      errors[where] = t("automation_rules.builder.bad_format");
  });

  if (form.actions.length === 0) errors.actions = t("automation_rules.builder.actions_required");
  form.actions.forEach((action, index) => {
    const info = types.actions.find((item) => item.key === action.type);
    if (!info) return;
    const found = validateConfig(t, info.config_schema, action.config);
    for (const [key, when] of Object.entries(REQUIRED_WHEN[action.type] ?? {})) {
      const applies = Object.entries(when).every(([other, value]) => action.config[other] === value);
      if (applies && isBlank(action.config[key]) && !found[key]) found[key] = required;
    }
    Object.assign(errors, prefixed(`actions[${index}].config`, found));
  });

  const runs = form.max_runs_per_hour;
  if (!Number.isInteger(runs) || runs < MAX_RUNS_PER_HOUR.min || runs > MAX_RUNS_PER_HOUR.max)
    errors.max_runs_per_hour = t("automation_rules.builder.out_of_range", MAX_RUNS_PER_HOUR);
  return errors;
};

// --------------------------------------------------------------------------- work items

/**
 * The fields of an edited rule that differ from the rule as it was loaded, so a rename or a new limit does not send
 * (and have the API check again) a trigger, conditions and actions nobody touched: an action can stop passing its
 * check for reasons outside the edit, such as a private channel the editor is not in.
 */
export const changedFields = (form: TRuleForm, original: TAutomationRule): Partial<TAutomationRuleWrite> => {
  const next = formToWrite(form, original);
  const before = formToWrite(ruleToForm(original), original);
  const changed: Partial<TAutomationRuleWrite> = {};
  for (const key of Object.keys(next) as (keyof TAutomationRuleWrite)[]) {
    if (JSON.stringify(next[key]) !== JSON.stringify(before[key])) Object.assign(changed, { [key]: next[key] });
  }
  // The API starts a new trigger type from an empty config unless one is sent with it.
  if ("trigger_type" in changed) changed.trigger_config = next.trigger_config;
  return changed;
};

/** Whether `text` is a work item id rather than a key such as APP-12. */
export const isUuid = (text: string) =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(text.trim());

/** `APP-12` → `["APP", "12"]`, or null. */
export const parseWorkItemKey = (text: string): [string, string] | null => {
  const match = /^([A-Za-z0-9]+)-(\d+)$/.exec(text.trim());
  return match ? [match[1].toUpperCase(), match[2]] : null;
};
