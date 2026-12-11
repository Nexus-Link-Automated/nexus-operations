/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type {
  TIssue,
  TWorkItemRelationDefinition,
  TWorkItemProperty,
  TWorkItemPropertyInput,
  TWorkItemPropertyScalar,
  TWorkItemPropertyValue,
  TWorkItemPropertyValueMap,
  TWorkItemTemplate,
  TWorkItemTemplateData,
  TWorkItemType,
} from "@plane/types";

/** What the web app edits a property as. Everything else (formula, file, cascading, release, rich text) is shown read only. */
export type TPropertyKind =
  | "text"
  | "paragraph"
  | "number"
  | "date"
  | "boolean"
  | "option"
  | "url"
  | "email"
  | "member"
  | "work_item"
  | "unsupported";

/** The kinds a property can be created as in the web app, in the order the picker lists them. */
export const CREATABLE_KINDS = ["text", "number", "date", "boolean", "option", "url", "email", "member"] as const;
export type TCreatableKind = (typeof CREATABLE_KINDS)[number];

/** The API's property_type (and relation_type) for a kind the web app creates. */
export const KIND_TO_API: Record<
  TCreatableKind,
  Pick<TWorkItemProperty, "property_type" | "relation_type"> & { multiCapable: boolean }
> = {
  text: { property_type: "TEXT", relation_type: null, multiCapable: false },
  number: { property_type: "DECIMAL", relation_type: null, multiCapable: false },
  date: { property_type: "DATETIME", relation_type: null, multiCapable: false },
  boolean: { property_type: "BOOLEAN", relation_type: null, multiCapable: false },
  option: { property_type: "OPTION", relation_type: null, multiCapable: true },
  url: { property_type: "URL", relation_type: null, multiCapable: false },
  email: { property_type: "EMAIL", relation_type: null, multiCapable: false },
  member: { property_type: "RELATION", relation_type: "USER", multiCapable: true },
};

export const propertyKind = (property: Pick<TWorkItemProperty, "property_type" | "relation_type" | "settings">) => {
  switch (property.property_type) {
    case "TEXT":
      return property.settings?.display_format === "multi-line" ? "paragraph" : "text";
    case "DECIMAL":
      return "number";
    case "DATETIME":
      return "date";
    case "BOOLEAN":
      return "boolean";
    case "OPTION":
      return "option";
    case "URL":
      return "url";
    case "EMAIL":
      return "email";
    case "RELATION":
      if (property.relation_type === "USER") return "member";
      if (property.relation_type === "ISSUE") return "work_item";
      return "unsupported";
    default:
      return "unsupported";
  }
};

/** The creatable kind a stored property is edited as in the property form, or null when it cannot be. */
export const creatableKindOf = (property: TWorkItemProperty): TCreatableKind | null => {
  const kind = propertyKind(property);
  if (kind === "paragraph") return "text";
  return (CREATABLE_KINDS as readonly string[]).includes(kind) ? (kind as TCreatableKind) : null;
};

/**
 * Shown but not edited in the web app: a read-only TEXT property (its value is set through the API, by an agent or an
 * import), a work item relation, and the types the web app has no input for.
 */
export const isReadOnlyProperty = (property: Pick<TWorkItemProperty, "property_type" | "relation_type" | "settings">) =>
  ["unsupported", "work_item"].includes(propertyKind(property)) ||
  (property.property_type === "TEXT" && property.settings?.display_format === "readonly");

export const isEmptyInput = (input: TWorkItemPropertyInput | undefined): boolean =>
  input === null ||
  input === undefined ||
  (typeof input === "string" && input.trim() === "") ||
  (Array.isArray(input) && input.length === 0);

/** Stored values by property id: every value, as a list, in the order the API answered. */
export const valuesFromRows = (rows: TWorkItemPropertyValue[]): Record<string, TWorkItemPropertyScalar[]> => {
  const map: Record<string, TWorkItemPropertyScalar[]> = {};
  for (const row of rows) {
    if (row.value === null || row.value === undefined) continue;
    (map[row.property_id] ??= []).push(row.value);
  }
  return map;
};

/** The edited form of a property's stored values: a list for a multi-value property, else the first value or null. */
export const inputFromStored = (
  property: Pick<TWorkItemProperty, "is_multi">,
  stored: TWorkItemPropertyScalar[] | undefined
): TWorkItemPropertyInput => {
  if (property.is_multi) return stored ? [...stored] : [];
  return stored && stored.length > 0 ? stored[0] : null;
};

/** The property's default, from its `default_value` strings (and an OPTION's default options). */
export const defaultInput = (property: TWorkItemProperty): TWorkItemPropertyInput => {
  const kind = propertyKind(property);
  let defaults: string[] = [...(property.default_value ?? [])];
  if (kind === "option" && defaults.length === 0) {
    defaults = (property.options ?? []).filter((o) => o.is_default && o.is_active).map((o) => o.id);
  }
  if (defaults.length === 0) return property.is_multi ? [] : null;
  if (kind === "boolean") return defaults[0] === "true";
  if (kind === "number") {
    const parsed = Number(defaults[0]);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return property.is_multi ? defaults : defaults[0];
};

// Close to Django's URLValidator and validate_email, which the API applies: a scheme and a dotted host, and an
// address with a dotted domain. The API stays the judge; this saves a round trip for the common mistakes.
const URL_PATTERN = /^(https?|ftps?):\/\/(localhost|[^\s/:?#]+\.[^\s/:?#]+|\[[0-9a-f:.]+\])(:\d{1,5})?([/?#]\S*)?$/i;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export type TPropertyValueError = "required" | "number" | "url" | "email" | "date" | "option" | "single" | "read_only";

const isValidDate = (value: string) => {
  if (!DATE_PATTERN.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
};

/**
 * Why `input` is not a value the API accepts for `property`, or null when it is. An empty input is an error only for
 * a required property (`required`); read-only properties are not checked (`read_only` is never returned for them).
 */
export const validatePropertyValue = (
  property: TWorkItemProperty,
  input: TWorkItemPropertyInput | undefined
): TPropertyValueError | null => {
  if (isEmptyInput(input)) return property.is_required && !isReadOnlyProperty(property) ? "required" : null;
  if (isReadOnlyProperty(property)) return null;
  if (Array.isArray(input) && !property.is_multi) return "single";
  const values = Array.isArray(input) ? input : [input as TWorkItemPropertyScalar];
  const kind = propertyKind(property);
  for (const value of values) {
    if (kind === "number" && (typeof value === "boolean" || !Number.isFinite(Number(value)) || value === ""))
      return "number";
    if (kind === "url" && !URL_PATTERN.test(String(value).trim())) return "url";
    if (kind === "email" && !EMAIL_PATTERN.test(String(value).trim())) return "email";
    if (kind === "date" && !isValidDate(String(value))) return "date";
    if (kind === "option" && !(property.options ?? []).some((o) => o.id === value)) return "option";
  }
  return null;
};

/** The value to send for a non-empty, valid input: numbers as numbers, text trimmed. */
export const toApiValue = (
  property: TWorkItemProperty,
  input: TWorkItemPropertyInput
): TWorkItemPropertyScalar | TWorkItemPropertyScalar[] => {
  const kind = propertyKind(property);
  const one = (value: TWorkItemPropertyScalar): TWorkItemPropertyScalar => {
    if (kind === "number") return Number(value);
    if (kind === "boolean") return value === true || value === "true";
    return typeof value === "string" && kind !== "paragraph" ? value.trim() : value;
  };
  if (Array.isArray(input)) return input.map(one);
  return one(input as TWorkItemPropertyScalar);
};

/** Every property's error for `values`, keyed by property id; empty when all are valid. */
export const validatePropertyValues = (
  properties: TWorkItemProperty[],
  values: TWorkItemPropertyValueMap
): Record<string, TPropertyValueError> => {
  const errors: Record<string, TPropertyValueError> = {};
  for (const property of properties) {
    if (!property.is_active) continue;
    const error = validatePropertyValue(property, values[property.id]);
    if (error) errors[property.id] = error;
  }
  return errors;
};

/** Active properties in display order. */
export const activeProperties = (properties: TWorkItemProperty[] | undefined) =>
  (properties ?? [])
    .filter((p) => p.is_active)
    // oxlint-disable-next-line unicorn/no-array-sort -- sorts a fresh copy; the web app's TS lib (ES2022) has no toSorted
    .sort((a, b) => a.sort_order - b.sort_order);

/** What a template sets on a new work item, limited to what exists in the project it is created in. */
export type TTemplatePrefill = {
  form: Partial<TIssue>;
  typeId: string | null;
  properties: TWorkItemPropertyValueMap;
};

export type TTemplatePrefillContext = {
  /** The types imported into the project. */
  projectTypes: TWorkItemType[];
  labelIds: string[];
  memberIds: string[];
  stateIds: string[];
};

const PRIORITIES = new Set(["urgent", "high", "medium", "low", "none"]);

const asStringList = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];

/**
 * The work item fields a template prefills: its name, description, priority, state, labels, assignees, type and
 * custom property values. Ids the project does not have (a deleted label, a type not imported) are dropped, so the
 * template still applies, and the API keys MCP writes (`labels`, `assignees`, `state`) are read too.
 */
export const templatePrefill = (template: TWorkItemTemplate, context: TTemplatePrefillContext): TTemplatePrefill => {
  const data = (template.template_data ?? {}) as TWorkItemTemplateData & Record<string, unknown>;
  const form: Partial<TIssue> = {};
  if (typeof data.name === "string" && data.name.trim()) form.name = data.name;
  const description = typeof data.description_html === "string" ? data.description_html : template.description_html;
  if (description) form.description_html = description;
  if (typeof data.priority === "string" && PRIORITIES.has(data.priority))
    form.priority = data.priority as TIssue["priority"];
  const stateId =
    typeof data.state_id === "string" ? data.state_id : typeof data.state === "string" ? data.state : null;
  if (stateId && context.stateIds.includes(stateId)) form.state_id = stateId;
  const labels = asStringList(data.label_ids ?? data.labels).filter((id) => context.labelIds.includes(id));
  if (labels.length) form.label_ids = labels;
  const assignees = asStringList(data.assignee_ids ?? data.assignees).filter((id) => context.memberIds.includes(id));
  if (assignees.length) form.assignee_ids = assignees;

  const rawType = typeof data.type_id === "string" ? data.type_id : typeof data.type === "string" ? data.type : null;
  const typeId = rawType && context.projectTypes.some((t) => t.id === rawType && t.is_active) ? rawType : null;
  if (typeId) form.type_id = typeId;

  const properties: TWorkItemPropertyValueMap = {};
  if (typeId && data.properties && typeof data.properties === "object") {
    for (const [propertyId, value] of Object.entries(data.properties)) {
      if (value !== undefined) properties[propertyId] = value;
    }
  }
  return { form, typeId, properties };
};

/** The API's reason for a refusal (its own message), or a generic one. */
export const schemaErrorMessage = (t: (key: string) => string, error: unknown): string => {
  const message = error instanceof Error ? error.message : "";
  const status = (error as { status?: number } | undefined)?.status;
  if (status === 403) return t("work_item_schema.errors.forbidden");
  if (message && status) return message;
  return t("work_item_schema.errors.generic");
};

const escapeHtml = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** A template description typed as plain text, as the editor's HTML: one paragraph per line. */
export const textToHtml = (text: string): string =>
  text.trim() === ""
    ? ""
    : text
        .split("\n")
        .map((line) => `<p>${escapeHtml(line)}</p>`)
        .join("");

/** A stored description as plain text for the template form: paragraphs and line breaks become new lines. */
export const htmlToText = (html: string): string =>
  html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|h[1-6]|li)>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\n+$/, "");

/** One way to add a relation: a definition, read from this work item's side by its outward or inward label. */
export type TRelationChoice = { definition: TWorkItemRelationDefinition; label: string };

/** The labels a work item can be related by: each active definition's outward label, and its inward one if different. */
export const relationChoices = (definitions: TWorkItemRelationDefinition[]): TRelationChoice[] =>
  definitions.flatMap((definition) => {
    const outward = definition.outward || definition.name;
    const inward = definition.inward || outward;
    return outward === inward
      ? [{ definition, label: outward }]
      : [
          { definition, label: outward },
          { definition, label: inward },
        ];
  });

/** An option as edited in the form: `id` for one that exists, none for a new one. */
export type TOptionDraft = { key: string; id?: string; name: string; is_default: boolean };

/** What to send to make the stored options match the drafts: options to create, rename or re-default, and delete. */
export const optionChanges = (current: TWorkItemProperty["options"], drafts: TOptionDraft[]) => {
  const existing = new Map((current ?? []).map((option) => [option.id, option]));
  const create = drafts.filter((d) => !d.id).map((d, i) => ({ name: d.name.trim(), is_default: d.is_default, i }));
  const update = drafts
    .filter((d) => d.id && existing.has(d.id))
    .filter((d) => {
      const option = existing.get(d.id ?? "");
      return option && (option.name !== d.name.trim() || option.is_default !== d.is_default);
    })
    .map((d) => ({ id: d.id ?? "", name: d.name.trim(), is_default: d.is_default }));
  const kept = new Set(drafts.map((d) => d.id).filter(Boolean));
  const remove = [...existing.keys()].filter((id) => !kept.has(id));
  return { create, update, remove };
};
