/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

/**
 * Work item types, their custom properties and values, work item templates and relation definitions
 * (`plane.nexus` in the API, in plane-sdk's wire format).
 */

/** A work item type in the workspace catalogue. `project_ids`: the projects it is imported into. */
export type TWorkItemType = {
  id: string;
  name: string;
  description: string;
  logo_props: Record<string, unknown>;
  is_epic: boolean;
  is_default: boolean;
  is_active: boolean;
  level: number;
  project_ids: string[];
  workspace: string;
  created_at: string | null;
  updated_at: string | null;
};

export type TWorkItemTypePayload = Partial<Pick<TWorkItemType, "name" | "description" | "is_active" | "logo_props">> & {
  /** Replaces the projects the type is imported into. */
  project_ids?: string[];
};

/** Every property type the API accepts. FORMULA, FILE and CASCADING are stored but not editable in the web app. */
export type TWorkItemPropertyType =
  | "TEXT"
  | "DATETIME"
  | "DECIMAL"
  | "BOOLEAN"
  | "OPTION"
  | "RELATION"
  | "URL"
  | "EMAIL"
  | "FILE"
  | "FORMULA"
  | "CASCADING";

/** What a RELATION property points at. */
export type TWorkItemPropertyRelationType = "ISSUE" | "USER" | "RELEASE" | "RICH_TEXT";

export type TWorkItemTextFormat = "single-line" | "multi-line" | "readonly";

export type TWorkItemPropertyOption = {
  id: string;
  name: string;
  description: string;
  sort_order: number;
  is_active: boolean;
  is_default: boolean;
  property: string;
  parent: string | null;
  logo_props: Record<string, unknown>;
};

export type TWorkItemPropertyOptionPayload = Partial<
  Pick<TWorkItemPropertyOption, "name" | "description" | "sort_order" | "is_active" | "is_default">
>;

export type TWorkItemProperty = {
  id: string;
  name: string;
  display_name: string;
  description: string;
  sort_order: number;
  property_type: TWorkItemPropertyType;
  relation_type: TWorkItemPropertyRelationType | null;
  is_required: boolean;
  /** Default values as strings: an option id, "true"/"false", a number or a date, as the property takes them. */
  default_value: string[];
  /** TEXT: `{display_format}`; DATETIME: `{display_format}`; otherwise empty. */
  settings: { display_format?: string } & Record<string, unknown>;
  is_active: boolean;
  is_multi: boolean;
  /** The types the property is attached to. */
  issue_type_ids: string[];
  /** OPTION and CASCADING only; null otherwise. */
  options: TWorkItemPropertyOption[] | null;
  logo_props: Record<string, unknown>;
  workspace: string;
};

export type TWorkItemPropertyPayload = Partial<
  Pick<
    TWorkItemProperty,
    | "display_name"
    | "description"
    | "property_type"
    | "relation_type"
    | "is_required"
    | "default_value"
    | "settings"
    | "is_active"
    | "is_multi"
    | "sort_order"
  >
> & {
  /** On create only: the OPTION property's first options. */
  options?: TWorkItemPropertyOptionPayload[];
};

/** A scalar the API stores for a property: text, an ISO date, a number, a boolean, or an id. */
export type TWorkItemPropertyScalar = string | number | boolean;

/** One stored value (a multi-value property has one row per value). */
export type TWorkItemPropertyValue = {
  id: string;
  property_id: string;
  issue_id: string;
  value: TWorkItemPropertyScalar | null;
  value_type: string;
  value_detail: { id: string; description_html: string; description_stripped: string } | null;
  created_at: string | null;
  updated_at: string | null;
};

/** What the web app edits per property: one scalar, or a list for a multi-value property; null is no value. */
export type TWorkItemPropertyInput = TWorkItemPropertyScalar | TWorkItemPropertyScalar[] | null;

/** Property id → its value(s) on one work item. */
export type TWorkItemPropertyValueMap = Record<string, TWorkItemPropertyInput>;

/**
 * The work item a template creates. Every key is optional; ids that no longer exist in the project are dropped when
 * the template is applied. `properties` maps a custom property id to its value.
 */
export type TWorkItemTemplateData = {
  name?: string;
  description_html?: string;
  priority?: string;
  type_id?: string | null;
  state_id?: string | null;
  label_ids?: string[];
  assignee_ids?: string[];
  properties?: TWorkItemPropertyValueMap;
};

export type TWorkItemTemplate = {
  id: string;
  name: string;
  description: string;
  short_description: string;
  description_html: string;
  template_data: TWorkItemTemplateData;
  template_type: string;
  logo_props: Record<string, unknown>;
  /** Null for a workspace template. */
  project: string | null;
  workspace: string;
  created_at: string | null;
  updated_at: string | null;
};

export type TWorkItemTemplatePayload = {
  name?: string;
  short_description?: string;
  template_data?: TWorkItemTemplateData;
};

/** A relation between work items with an outward and an inward label. Built-in ones (relates to, duplicate) too. */
export type TWorkItemRelationDefinition = {
  id: string;
  name: string;
  outward: string;
  inward: string;
  is_default: boolean;
  is_active: boolean;
  color: string;
  sort_order: number;
  /** CE's relates_to and duplicate: listed with stable ids, not editable. */
  is_built_in?: boolean;
};

export type TWorkItemRelationDefinitionPayload = Partial<
  Pick<TWorkItemRelationDefinition, "name" | "outward" | "inward" | "is_active" | "color" | "sort_order">
>;

/** A work item related to another, as `work-item-relations/` lists it. */
export type TWorkItemRelatedItem = {
  id: string;
  name: string;
  sequence_id: number;
  project_id: string;
  project_identifier?: string;
  state_id: string | null;
  priority: string | null;
  type_id: string | null;
  /** The label from the viewed work item's side. */
  relation_type: string;
  relation_definition_id?: string;
};

/** Label → the related work items, as `work-item-relations/` answers. */
export type TWorkItemRelationsByLabel = Record<string, TWorkItemRelatedItem[]>;

/** A project's feature switches, as `features/` answers (only what the web app reads). */
export type TProjectNexusFeatures = {
  work_item_types: boolean;
} & Record<string, boolean>;

/** The API's refusal codes for these resources. */
export type TWorkItemSchemaErrorCode = "workspace_managed" | "type_in_use" | "already_exists" | "AMBIGUOUS_RELATION";
