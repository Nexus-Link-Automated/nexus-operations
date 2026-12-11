/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

/** Customers (CRM), their custom properties, requests and linked work items (`plane.nexus` in the API). */

export type TCustomer = {
  id: string;
  workspace: string;
  name: string;
  description: Record<string, unknown>;
  description_html: string;
  description_stripped: string | null;
  email: string | null;
  website_url: string | null;
  logo_props: Record<string, unknown>;
  logo_asset: string | null;
  logo_url: string | null;
  /** Shown as "Industry". */
  domain: string | null;
  employees: number | null;
  /** One of CUSTOMER_STAGES, or free text from an import. */
  stage: string | null;
  /** One of CUSTOMER_CONTRACT_STATUSES, or free text from an import. */
  contract_status: string | null;
  /** Annual revenue, as text. */
  revenue: string | null;
  external_source: string | null;
  external_id: string | null;
  customer_request_count: number;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
  created_by: string | null;
  updated_by: string | null;
};

/** The fields a create or edit sends. */
export type TCustomerPayload = Partial<
  Pick<
    TCustomer,
    | "name"
    | "description_html"
    | "email"
    | "website_url"
    | "domain"
    | "employees"
    | "stage"
    | "contract_status"
    | "revenue"
  >
>;

export const CUSTOMER_STAGES = [
  "lead",
  "sales_qualified_lead",
  "contract_negotiation",
  "closed_won",
  "closed_lost",
] as const;
export type TCustomerStage = (typeof CUSTOMER_STAGES)[number];

export const CUSTOMER_CONTRACT_STATUSES = ["active", "pre_contract", "signed", "inactive"] as const;
export type TCustomerContractStatus = (typeof CUSTOMER_CONTRACT_STATUSES)[number];

/** The customer list's sort fields; a leading `-` sorts descending. */
export const CUSTOMER_ORDER_FIELDS = [
  "name",
  "created_at",
  "updated_at",
  "employees",
  "stage",
  "contract_status",
  "customer_request_count",
] as const;
export type TCustomerOrderField = (typeof CUSTOMER_ORDER_FIELDS)[number];
export type TCustomerOrderBy = TCustomerOrderField | `-${TCustomerOrderField}`;

export type TCustomerListQuery = {
  /** Matches the name, email, website or industry. */
  search?: string;
  order_by?: TCustomerOrderBy;
  /** Property id → the values to match (any of them); every property listed must match. */
  property_filters?: Record<string, string[]>;
  /** Only the customers linked to this work item. */
  work_item_id?: string;
  per_page?: number;
  /** 0-based page. */
  page?: number;
};

export type TCustomerPage = {
  results: TCustomer[];
  total_count: number;
  total_pages: number;
  next_page_results: boolean;
  prev_page_results: boolean;
};

export const CUSTOMER_PROPERTY_TYPES = [
  "TEXT",
  "DECIMAL",
  "BOOLEAN",
  "DATETIME",
  "OPTION",
  "RELATION",
  "URL",
  "EMAIL",
  "FILE",
] as const;
export type TCustomerPropertyType = (typeof CUSTOMER_PROPERTY_TYPES)[number];

export const CUSTOMER_RELATION_TYPES = ["USER", "ISSUE"] as const;
export type TCustomerRelationType = (typeof CUSTOMER_RELATION_TYPES)[number];

export type TCustomerPropertyOption = {
  id: string;
  name: string;
  description: string | null;
  sort_order: number;
  is_active: boolean;
  is_default: boolean;
  property: string;
};

export type TCustomerProperty = {
  id: string;
  workspace: string;
  /** The key: a slug of the first display name, fixed once created. */
  name: string;
  display_name: string;
  description: string | null;
  sort_order: number;
  property_type: TCustomerPropertyType;
  relation_type: TCustomerRelationType | null;
  is_required: boolean;
  is_multi: boolean;
  is_active: boolean;
  default_value: string[];
  settings: Record<string, unknown>;
  options: TCustomerPropertyOption[];
  created_at: string;
  updated_at: string;
};

/** An inline option on a property create or update: `id` changes an existing one, no `id` adds one. */
export type TCustomerPropertyOptionInput = {
  id?: string;
  name?: string;
  is_default?: boolean;
  is_active?: boolean;
  sort_order?: number;
};

export type TCustomerPropertyPayload = {
  display_name?: string;
  description?: string | null;
  property_type?: TCustomerPropertyType;
  relation_type?: TCustomerRelationType | null;
  is_required?: boolean;
  is_multi?: boolean;
  is_active?: boolean;
  options?: TCustomerPropertyOptionInput[];
};

/** Property id → the customer's values. Every value is a string whatever the type (options as option ids). */
export type TCustomerPropertyValues = Record<string, string[]>;

export type TCustomerRequest = {
  id: string;
  workspace: string;
  customer: string;
  name: string;
  description: Record<string, unknown>;
  description_html: string;
  description_stripped: string | null;
  link: string | null;
  work_item_ids: string[];
  attachment_count: number;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
  created_by: string | null;
};

export type TCustomerRequestPayload = {
  name?: string;
  description_html?: string;
  link?: string | null;
  /** Replaces the request's linked work items. */
  work_item_ids?: string[];
};

/** A work item linked to a customer, directly or through one of its requests. */
export type TCustomerWorkItem = {
  id: string;
  name: string;
  state_id: string | null;
  state__name: string | null;
  state__group: string | null;
  state__color: string | null;
  priority: string;
  sequence_id: number;
  project_id: string;
  project__identifier: string;
  created_at: string;
  updated_at: string;
};

export type TCustomerRequestConversion = {
  project_id: string;
  name?: string;
  description_html?: string;
  state_id?: string;
  priority?: string;
};

export type TCustomerRequestConverted = {
  work_item: {
    id: string;
    name: string;
    sequence_id: number;
    project_id: string;
    project__identifier: string;
    state_id: string | null;
    priority: string;
  };
  customer_request: TCustomerRequest;
};

/** Refusal codes the customer API sends with some errors. */
export type TCustomerErrorCode =
  | "CUSTOMER_NAME_EXISTS"
  | "PROPERTY_NAME_EXISTS"
  | "LINK_NOT_FOUND"
  | "PROJECT_NOT_FOUND"
  | "PROJECT_FORBIDDEN";
