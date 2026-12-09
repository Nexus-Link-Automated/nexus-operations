/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { API_BASE_URL } from "@plane/constants";
import type {
  TCustomer,
  TCustomerErrorCode,
  TCustomerListQuery,
  TCustomerPage,
  TCustomerPayload,
  TCustomerProperty,
  TCustomerPropertyPayload,
  TCustomerPropertyValues,
  TCustomerRequest,
  TCustomerRequestConversion,
  TCustomerRequestConverted,
  TCustomerRequestPayload,
  TCustomerWorkItem,
} from "@plane/types";
import { APIService } from "../api.service";

/** A refused or failed customer request. `code` is the API's refusal code when it sent one. */
export class CustomerServiceError extends Error {
  readonly status: number;
  readonly code: TCustomerErrorCode | string | null;
  readonly data: unknown;

  constructor(status: number, data: unknown) {
    const body = (data as { error?: unknown; detail?: unknown; code?: unknown } | undefined) ?? {};
    const message = typeof body.error === "string" ? body.error : typeof body.detail === "string" ? body.detail : "";
    super(message || `Customer request failed (${status || "network error"})`);
    this.name = "CustomerServiceError";
    this.status = status;
    this.code = typeof body.code === "string" ? body.code : null;
    this.data = data;
  }
}

const toCustomerError = (error: unknown): CustomerServiceError => {
  const response = (error as { response?: { status?: number; data?: unknown } } | undefined)?.response;
  return new CustomerServiceError(response?.status ?? 0, response?.data);
};

type TPaginated<T> = {
  results: T[];
  total_count: number;
  total_pages: number;
  next_page_results: boolean;
  prev_page_results: boolean;
  next_cursor: string;
};

/** The API's largest page; lists the screens need whole (properties, requests) are read page by page at this size. */
const PAGE_SIZE = 100;

/**
 * Customers, their custom properties and values, requests and linked work items, through the web app's session routes
 * (the same paths as `/api/v1/`). Workspace members and admins use customers; only admins change properties; guests
 * get 403 everywhere. Every failure is thrown as a `CustomerServiceError`.
 */
export class CustomerService extends APIService {
  constructor(BASE_URL?: string) {
    super(BASE_URL || API_BASE_URL);
  }

  private base(workspaceSlug: string) {
    return `/api/workspaces/${workspaceSlug}`;
  }

  private customerPath(workspaceSlug: string, customerId: string) {
    return `${this.base(workspaceSlug)}/customers/${customerId}/`;
  }

  private propertyPath(workspaceSlug: string, propertyId: string) {
    return `${this.base(workspaceSlug)}/customer-properties/${propertyId}/`;
  }

  private async call<T>(request: Promise<{ data?: unknown } | undefined>): Promise<T> {
    try {
      const response = await request;
      return response?.data as T;
    } catch (error) {
      throw toCustomerError(error);
    }
  }

  /** Every page of a paginated list, in order. */
  private async all<T>(url: string): Promise<T[]> {
    const rows: T[] = [];
    for (let page = 0; ; page++) {
      const data = await this.call<TPaginated<T>>(
        this.get(url, { params: { per_page: PAGE_SIZE, cursor: `${PAGE_SIZE}:${page}:0` } })
      );
      rows.push(...(data?.results ?? []));
      if (!data?.next_page_results) return rows;
    }
  }

  // ------------------------------------------------------------------ customers

  /** One page of customers. `property_filters` and the page become the API's repeated query params. */
  async list(workspaceSlug: string, query: TCustomerListQuery = {}): Promise<TCustomerPage> {
    const params = new URLSearchParams();
    const perPage = query.per_page ?? 25;
    params.set("per_page", String(perPage));
    params.set("cursor", `${perPage}:${query.page ?? 0}:0`);
    if (query.search?.trim()) params.set("query", query.search.trim());
    if (query.order_by) params.set("order_by", query.order_by);
    if (query.work_item_id) params.set("work_item_id", query.work_item_id);
    for (const [propertyId, values] of Object.entries(query.property_filters ?? {})) {
      for (const value of values) params.append("property_filter", `${propertyId}:${value}`);
    }
    const data = await this.call<TPaginated<TCustomer>>(this.get(`${this.base(workspaceSlug)}/customers/`, { params }));
    return {
      results: data?.results ?? [],
      total_count: data?.total_count ?? 0,
      total_pages: data?.total_pages ?? 0,
      next_page_results: !!data?.next_page_results,
      prev_page_results: !!data?.prev_page_results,
    };
  }

  /** The customers linked to a work item (directly or through a request). */
  async listForWorkItem(workspaceSlug: string, workItemId: string): Promise<TCustomer[]> {
    const page = await this.list(workspaceSlug, { work_item_id: workItemId, order_by: "name", per_page: PAGE_SIZE });
    return page.results;
  }

  async retrieve(workspaceSlug: string, customerId: string): Promise<TCustomer> {
    return this.call(this.get(this.customerPath(workspaceSlug, customerId)));
  }

  /**
   * Adds a customer. Never an upsert (the API's default for plane-sdk): a customer with the same name, in any case, is
   * refused with `CUSTOMER_NAME_EXISTS` instead of being overwritten.
   */
  async create(workspaceSlug: string, data: TCustomerPayload): Promise<TCustomer> {
    return this.call(this.post(`${this.base(workspaceSlug)}/customers/`, data, { params: { upsert: "false" } }));
  }

  async update(workspaceSlug: string, customerId: string, data: TCustomerPayload): Promise<TCustomer> {
    return this.call(this.patch(this.customerPath(workspaceSlug, customerId), data));
  }

  /** Deletes the customer with its requests, values and work item links (the work items stay). */
  async remove(workspaceSlug: string, customerId: string): Promise<void> {
    await this.call(this.delete(this.customerPath(workspaceSlug, customerId)));
  }

  // ------------------------------------------------------------------ properties

  /** Every customer property in the workspace, in their order. */
  async listProperties(workspaceSlug: string): Promise<TCustomerProperty[]> {
    return this.all<TCustomerProperty>(`${this.base(workspaceSlug)}/customer-properties/`);
  }

  /** Workspace admins only. `options` adds the OPTION property's options. */
  async createProperty(workspaceSlug: string, data: TCustomerPropertyPayload): Promise<TCustomerProperty> {
    return this.call(this.post(`${this.base(workspaceSlug)}/customer-properties/`, data));
  }

  /** Workspace admins only. `options` without an id are added, with an id changed; the others are kept. */
  async updateProperty(
    workspaceSlug: string,
    propertyId: string,
    data: TCustomerPropertyPayload
  ): Promise<TCustomerProperty> {
    return this.call(this.patch(this.propertyPath(workspaceSlug, propertyId), data));
  }

  /** Workspace admins only. Removes every customer's values for it too. */
  async removeProperty(workspaceSlug: string, propertyId: string): Promise<void> {
    await this.call(this.delete(this.propertyPath(workspaceSlug, propertyId)));
  }

  /** Workspace admins only. Removes the customers' values that picked it too. */
  async removePropertyOption(workspaceSlug: string, propertyId: string, optionId: string): Promise<void> {
    await this.call(this.delete(`${this.propertyPath(workspaceSlug, propertyId)}options/${optionId}/`));
  }

  // ------------------------------------------------------------------ property values

  async getValues(workspaceSlug: string, customerId: string): Promise<TCustomerPropertyValues> {
    return (
      (await this.call<TCustomerPropertyValues>(
        this.get(`${this.customerPath(workspaceSlug, customerId)}property-values/`)
      )) ?? {}
    );
  }

  /** Replaces the values of the properties named; the others keep theirs. Answers every value the customer holds. */
  async setValues(
    workspaceSlug: string,
    customerId: string,
    values: TCustomerPropertyValues
  ): Promise<TCustomerPropertyValues> {
    return (
      (await this.call<TCustomerPropertyValues>(
        this.post(`${this.customerPath(workspaceSlug, customerId)}property-values/`, {
          customer_property_values: values,
        })
      )) ?? {}
    );
  }

  // ------------------------------------------------------------------ requests

  /** Every request of the customer, newest first. */
  async listRequests(workspaceSlug: string, customerId: string): Promise<TCustomerRequest[]> {
    return this.all<TCustomerRequest>(`${this.customerPath(workspaceSlug, customerId)}requests/`);
  }

  async createRequest(
    workspaceSlug: string,
    customerId: string,
    data: TCustomerRequestPayload
  ): Promise<TCustomerRequest> {
    return this.call(this.post(`${this.customerPath(workspaceSlug, customerId)}requests/`, data));
  }

  async updateRequest(
    workspaceSlug: string,
    customerId: string,
    requestId: string,
    data: TCustomerRequestPayload
  ): Promise<TCustomerRequest> {
    return this.call(this.patch(`${this.customerPath(workspaceSlug, customerId)}requests/${requestId}/`, data));
  }

  /** Deletes the request and the work item links made through it. */
  async removeRequest(workspaceSlug: string, customerId: string, requestId: string): Promise<void> {
    await this.call(this.delete(`${this.customerPath(workspaceSlug, customerId)}requests/${requestId}/`));
  }

  /** Creates a work item from the request in a project (project members only), linked through the request. */
  async convertRequest(
    workspaceSlug: string,
    customerId: string,
    requestId: string,
    data: TCustomerRequestConversion
  ): Promise<TCustomerRequestConverted> {
    return this.call(this.post(`${this.customerPath(workspaceSlug, customerId)}requests/${requestId}/convert/`, data));
  }

  // ------------------------------------------------------------------ linked work items

  /** Every work item linked to the customer (that the user may view), newest first. */
  async listWorkItems(workspaceSlug: string, customerId: string): Promise<TCustomerWorkItem[]> {
    return (
      (await this.call<TCustomerWorkItem[]>(this.get(`${this.customerPath(workspaceSlug, customerId)}issues/`))) ?? []
    );
  }

  /** Links work items to the customer, through `requestId` when given. Existing links are kept. */
  async linkWorkItems(workspaceSlug: string, customerId: string, workItemIds: string[], requestId?: string) {
    await this.call(
      this.post(
        `${this.customerPath(workspaceSlug, customerId)}issues/`,
        { issue_ids: workItemIds },
        requestId ? { params: { customer_request_id: requestId } } : {}
      )
    );
  }

  /** Unlinks a work item: only the link made through `requestId` when given, otherwise every link to it. */
  async unlinkWorkItem(workspaceSlug: string, customerId: string, workItemId: string, requestId?: string) {
    await this.call(
      this.delete(
        `${this.customerPath(workspaceSlug, customerId)}issues/${workItemId}/`,
        undefined,
        requestId ? { params: { customer_request_id: requestId } } : {}
      )
    );
  }
}
