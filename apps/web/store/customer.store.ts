/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { action, makeObservable, observable, runInAction } from "mobx";
import { CustomerService } from "@plane/services";
import type {
  TCustomer,
  TCustomerListQuery,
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

/** The REST calls the store makes. `CustomerService` in the app; a fake in tests. */
export type TCustomerStoreService = Pick<
  CustomerService,
  | "list"
  | "listForWorkItem"
  | "retrieve"
  | "create"
  | "update"
  | "remove"
  | "listProperties"
  | "createProperty"
  | "updateProperty"
  | "removeProperty"
  | "removePropertyOption"
  | "getValues"
  | "setValues"
  | "listRequests"
  | "createRequest"
  | "updateRequest"
  | "removeRequest"
  | "convertRequest"
  | "listWorkItems"
  | "linkWorkItems"
  | "unlinkWorkItem"
>;

/** The customer list page the screen shows: which customers, in order, and how many there are in all. */
export type TCustomerListPage = {
  ids: string[];
  total_count: number;
  total_pages: number;
  /** The query this page answers. */
  query: TCustomerListQuery;
};

const upsert = <T extends { id: string }>(rows: T[] | undefined, row: T, where: "start" | "end" = "end") => {
  if (!rows) return [row];
  if (rows.some((existing) => existing.id === row.id))
    return rows.map((existing) => (existing.id === row.id ? row : existing));
  return where === "start" ? [row, ...rows] : [...rows, row];
};

export interface ICustomerStore {
  /** Customer id → the customer, for every customer loaded in any list or detail. */
  customerMap: Record<string, TCustomer>;
  /** Workspace slug → the list page last loaded there. */
  listMap: Record<string, TCustomerListPage>;
  /** Workspace slug → its customer properties, in order. */
  propertiesMap: Record<string, TCustomerProperty[]>;
  /** Customer id → its custom property values. */
  valuesMap: Record<string, TCustomerPropertyValues>;
  /** Customer id → its requests, newest first. */
  requestsMap: Record<string, TCustomerRequest[]>;
  /** Customer id → its linked work items, newest first. */
  workItemsMap: Record<string, TCustomerWorkItem[]>;
  /** Work item id → the customers linked to it, by name. */
  workItemCustomersMap: Record<string, TCustomer[]>;

  getCustomer: (customerId: string | null | undefined) => TCustomer | undefined;
  getListPage: (workspaceSlug: string | null | undefined) => TCustomerListPage | undefined;
  getProperties: (workspaceSlug: string | null | undefined) => TCustomerProperty[] | undefined;

  /** Loads one page of the list. An answer to an older request than the newest is dropped. */
  fetchCustomers: (workspaceSlug: string, query: TCustomerListQuery) => Promise<TCustomerListPage | undefined>;
  /** Customers whose name, email, website or industry match, by name (the pickers); nothing is stored. */
  searchCustomers: (workspaceSlug: string, search: string) => Promise<TCustomer[]>;
  fetchCustomer: (workspaceSlug: string, customerId: string) => Promise<TCustomer>;
  createCustomer: (workspaceSlug: string, data: TCustomerPayload) => Promise<TCustomer>;
  updateCustomer: (workspaceSlug: string, customerId: string, data: TCustomerPayload) => Promise<TCustomer>;
  removeCustomer: (workspaceSlug: string, customerId: string) => Promise<void>;

  fetchProperties: (workspaceSlug: string) => Promise<TCustomerProperty[]>;
  createProperty: (workspaceSlug: string, data: TCustomerPropertyPayload) => Promise<TCustomerProperty>;
  updateProperty: (
    workspaceSlug: string,
    propertyId: string,
    data: TCustomerPropertyPayload
  ) => Promise<TCustomerProperty>;
  removeProperty: (workspaceSlug: string, propertyId: string) => Promise<void>;
  removePropertyOption: (workspaceSlug: string, propertyId: string, optionId: string) => Promise<void>;

  fetchValues: (workspaceSlug: string, customerId: string) => Promise<TCustomerPropertyValues>;
  setValues: (
    workspaceSlug: string,
    customerId: string,
    values: TCustomerPropertyValues
  ) => Promise<TCustomerPropertyValues>;

  fetchRequests: (workspaceSlug: string, customerId: string) => Promise<TCustomerRequest[]>;
  createRequest: (
    workspaceSlug: string,
    customerId: string,
    data: TCustomerRequestPayload
  ) => Promise<TCustomerRequest>;
  updateRequest: (
    workspaceSlug: string,
    customerId: string,
    requestId: string,
    data: TCustomerRequestPayload
  ) => Promise<TCustomerRequest>;
  removeRequest: (workspaceSlug: string, customerId: string, requestId: string) => Promise<void>;
  /** Creates a work item from the request; the request and the customer's work items are refreshed. */
  convertRequest: (
    workspaceSlug: string,
    customerId: string,
    requestId: string,
    data: TCustomerRequestConversion
  ) => Promise<TCustomerRequestConverted>;

  fetchWorkItems: (workspaceSlug: string, customerId: string) => Promise<TCustomerWorkItem[]>;
  /** Links work items (through `requestId` when given), then reloads what the link changes. */
  linkWorkItems: (
    workspaceSlug: string,
    customerId: string,
    workItemIds: string[],
    requestId?: string
  ) => Promise<void>;
  /** Unlinks a work item (only through `requestId` when given), then reloads what the link changes. */
  unlinkWorkItem: (workspaceSlug: string, customerId: string, workItemId: string, requestId?: string) => Promise<void>;

  fetchWorkItemCustomers: (workspaceSlug: string, workItemId: string) => Promise<TCustomer[]>;
  /** Links the work item to a customer directly (the sidebar panel). */
  linkCustomerToWorkItem: (workspaceSlug: string, workItemId: string, customerId: string) => Promise<void>;
  /** Removes every link between the work item and the customer, direct or through a request. */
  unlinkCustomerFromWorkItem: (workspaceSlug: string, workItemId: string, customerId: string) => Promise<void>;
}

/**
 * Customers per workspace: the list page, each customer's details, custom property values, requests and linked work
 * items, the workspace's customer properties, and the customers of each work item. Every action throws the API's
 * refusal as a `CustomerServiceError` for the caller to show.
 */
export class CustomerStore implements ICustomerStore {
  customerMap: Record<string, TCustomer> = {};
  listMap: Record<string, TCustomerListPage> = {};
  propertiesMap: Record<string, TCustomerProperty[]> = {};
  valuesMap: Record<string, TCustomerPropertyValues> = {};
  requestsMap: Record<string, TCustomerRequest[]> = {};
  workItemsMap: Record<string, TCustomerWorkItem[]> = {};
  workItemCustomersMap: Record<string, TCustomer[]> = {};

  private service: TCustomerStoreService;
  // The newest list request per workspace: an older one that answers later is dropped.
  private listRequests: Record<string, number> = {};

  constructor(options: { service?: TCustomerStoreService } = {}) {
    makeObservable<CustomerStore, "putCustomer">(this, {
      customerMap: observable,
      listMap: observable,
      propertiesMap: observable,
      valuesMap: observable,
      requestsMap: observable,
      workItemsMap: observable,
      workItemCustomersMap: observable,
      fetchCustomers: action,
      fetchCustomer: action,
      createCustomer: action,
      updateCustomer: action,
      removeCustomer: action,
      fetchProperties: action,
      createProperty: action,
      updateProperty: action,
      removeProperty: action,
      removePropertyOption: action,
      fetchValues: action,
      setValues: action,
      fetchRequests: action,
      createRequest: action,
      updateRequest: action,
      removeRequest: action,
      convertRequest: action,
      fetchWorkItems: action,
      linkWorkItems: action,
      unlinkWorkItem: action,
      fetchWorkItemCustomers: action,
      linkCustomerToWorkItem: action,
      unlinkCustomerFromWorkItem: action,
      putCustomer: action,
    });
    this.service = options.service ?? new CustomerService();
  }

  getCustomer = (customerId: string | null | undefined) => (customerId ? this.customerMap[customerId] : undefined);

  getListPage = (workspaceSlug: string | null | undefined) => (workspaceSlug ? this.listMap[workspaceSlug] : undefined);

  getProperties = (workspaceSlug: string | null | undefined) =>
    workspaceSlug ? this.propertiesMap[workspaceSlug] : undefined;

  private putCustomer(customer: TCustomer) {
    this.customerMap[customer.id] = customer;
    // Work item panels show the customer's name: keep their copies current.
    for (const [workItemId, customers] of Object.entries(this.workItemCustomersMap)) {
      if (customers.some((existing) => existing.id === customer.id)) {
        this.workItemCustomersMap[workItemId] = customers.map((existing) =>
          existing.id === customer.id ? customer : existing
        );
      }
    }
  }

  // ------------------------------------------------------------------ customers

  fetchCustomers = async (workspaceSlug: string, query: TCustomerListQuery) => {
    const requestId = (this.listRequests[workspaceSlug] ?? 0) + 1;
    this.listRequests[workspaceSlug] = requestId;
    let page: Awaited<ReturnType<TCustomerStoreService["list"]>>;
    try {
      page = await this.service.list(workspaceSlug, query);
    } catch (error) {
      // An older request's failure is not the screen's: the newer request decides what it shows.
      if (this.listRequests[workspaceSlug] !== requestId) return undefined;
      throw error;
    }
    if (this.listRequests[workspaceSlug] !== requestId) return undefined;
    const listPage: TCustomerListPage = {
      ids: page.results.map((customer) => customer.id),
      total_count: page.total_count,
      total_pages: page.total_pages,
      query,
    };
    runInAction(() => {
      for (const customer of page.results) this.customerMap[customer.id] = customer;
      this.listMap[workspaceSlug] = listPage;
    });
    return listPage;
  };

  searchCustomers = async (workspaceSlug: string, search: string) => {
    const page = await this.service.list(workspaceSlug, { search, order_by: "name", per_page: 20 });
    return page.results;
  };

  fetchCustomer = async (workspaceSlug: string, customerId: string) => {
    const customer = await this.service.retrieve(workspaceSlug, customerId);
    this.putCustomer(customer);
    return customer;
  };

  createCustomer = async (workspaceSlug: string, data: TCustomerPayload) => {
    const customer = await this.service.create(workspaceSlug, data);
    this.putCustomer(customer);
    return customer;
  };

  updateCustomer = async (workspaceSlug: string, customerId: string, data: TCustomerPayload) => {
    const customer = await this.service.update(workspaceSlug, customerId, data);
    this.putCustomer(customer);
    return customer;
  };

  removeCustomer = async (workspaceSlug: string, customerId: string) => {
    await this.service.remove(workspaceSlug, customerId);
    runInAction(() => {
      delete this.customerMap[customerId];
      delete this.valuesMap[customerId];
      delete this.requestsMap[customerId];
      delete this.workItemsMap[customerId];
      const page = this.listMap[workspaceSlug];
      if (page?.ids.includes(customerId)) {
        this.listMap[workspaceSlug] = {
          ...page,
          ids: page.ids.filter((id) => id !== customerId),
          total_count: Math.max(0, page.total_count - 1),
        };
      }
      for (const [workItemId, customers] of Object.entries(this.workItemCustomersMap)) {
        this.workItemCustomersMap[workItemId] = customers.filter((customer) => customer.id !== customerId);
      }
    });
  };

  // ------------------------------------------------------------------ properties

  fetchProperties = async (workspaceSlug: string) => {
    const properties = await this.service.listProperties(workspaceSlug);
    runInAction(() => {
      this.propertiesMap[workspaceSlug] = properties;
    });
    return properties;
  };

  createProperty = async (workspaceSlug: string, data: TCustomerPropertyPayload) => {
    const property = await this.service.createProperty(workspaceSlug, data);
    runInAction(() => {
      this.propertiesMap[workspaceSlug] = upsert(this.propertiesMap[workspaceSlug], property);
    });
    return property;
  };

  updateProperty = async (workspaceSlug: string, propertyId: string, data: TCustomerPropertyPayload) => {
    const property = await this.service.updateProperty(workspaceSlug, propertyId, data);
    runInAction(() => {
      this.propertiesMap[workspaceSlug] = upsert(this.propertiesMap[workspaceSlug], property);
    });
    return property;
  };

  removeProperty = async (workspaceSlug: string, propertyId: string) => {
    await this.service.removeProperty(workspaceSlug, propertyId);
    runInAction(() => {
      const properties = this.propertiesMap[workspaceSlug];
      if (properties) this.propertiesMap[workspaceSlug] = properties.filter((property) => property.id !== propertyId);
      for (const [customerId, values] of Object.entries(this.valuesMap)) {
        if (propertyId in values) {
          const rest = { ...values };
          delete rest[propertyId];
          this.valuesMap[customerId] = rest;
        }
      }
    });
  };

  removePropertyOption = async (workspaceSlug: string, propertyId: string, optionId: string) => {
    await this.service.removePropertyOption(workspaceSlug, propertyId, optionId);
    runInAction(() => {
      const properties = this.propertiesMap[workspaceSlug];
      if (properties) {
        // oxlint-disable-next-line oxc/no-map-spread -- a new object, so observers see the change
        this.propertiesMap[workspaceSlug] = properties.map((property) =>
          property.id === propertyId
            ? { ...property, options: property.options.filter((option) => option.id !== optionId) }
            : property
        );
      }
      for (const [customerId, values] of Object.entries(this.valuesMap)) {
        const held = values[propertyId];
        if (held?.includes(optionId)) {
          this.valuesMap[customerId] = { ...values, [propertyId]: held.filter((value) => value !== optionId) };
        }
      }
    });
  };

  // ------------------------------------------------------------------ values

  fetchValues = async (workspaceSlug: string, customerId: string) => {
    const values = await this.service.getValues(workspaceSlug, customerId);
    runInAction(() => {
      this.valuesMap[customerId] = values;
    });
    return values;
  };

  setValues = async (workspaceSlug: string, customerId: string, values: TCustomerPropertyValues) => {
    const saved = await this.service.setValues(workspaceSlug, customerId, values);
    runInAction(() => {
      this.valuesMap[customerId] = saved;
    });
    return saved;
  };

  // ------------------------------------------------------------------ requests

  fetchRequests = async (workspaceSlug: string, customerId: string) => {
    const requests = await this.service.listRequests(workspaceSlug, customerId);
    runInAction(() => {
      this.requestsMap[customerId] = requests;
    });
    return requests;
  };

  createRequest = async (workspaceSlug: string, customerId: string, data: TCustomerRequestPayload) => {
    const request = await this.service.createRequest(workspaceSlug, customerId, data);
    runInAction(() => {
      this.requestsMap[customerId] = upsert(this.requestsMap[customerId], request, "start");
      this.bumpRequestCount(customerId, 1);
    });
    return request;
  };

  updateRequest = async (
    workspaceSlug: string,
    customerId: string,
    requestId: string,
    data: TCustomerRequestPayload
  ) => {
    const request = await this.service.updateRequest(workspaceSlug, customerId, requestId, data);
    runInAction(() => {
      this.requestsMap[customerId] = upsert(this.requestsMap[customerId], request, "start");
    });
    // A change to the request's work items changes the customer's.
    if (data.work_item_ids) await this.fetchWorkItems(workspaceSlug, customerId).catch(() => undefined);
    return request;
  };

  removeRequest = async (workspaceSlug: string, customerId: string, requestId: string) => {
    await this.service.removeRequest(workspaceSlug, customerId, requestId);
    runInAction(() => {
      const requests = this.requestsMap[customerId];
      if (requests) this.requestsMap[customerId] = requests.filter((request) => request.id !== requestId);
      this.bumpRequestCount(customerId, -1);
    });
    // Its work item links went with it.
    await this.fetchWorkItems(workspaceSlug, customerId).catch(() => undefined);
  };

  convertRequest = async (
    workspaceSlug: string,
    customerId: string,
    requestId: string,
    data: TCustomerRequestConversion
  ) => {
    const converted = await this.service.convertRequest(workspaceSlug, customerId, requestId, data);
    runInAction(() => {
      this.requestsMap[customerId] = upsert(this.requestsMap[customerId], converted.customer_request);
    });
    await this.fetchWorkItems(workspaceSlug, customerId).catch(() => undefined);
    return converted;
  };

  private bumpRequestCount(customerId: string, by: number) {
    const customer = this.customerMap[customerId];
    if (customer) {
      this.customerMap[customerId] = {
        ...customer,
        customer_request_count: Math.max(0, customer.customer_request_count + by),
      };
    }
  }

  // ------------------------------------------------------------------ linked work items

  fetchWorkItems = async (workspaceSlug: string, customerId: string) => {
    const workItems = await this.service.listWorkItems(workspaceSlug, customerId);
    runInAction(() => {
      this.workItemsMap[customerId] = workItems;
    });
    return workItems;
  };

  linkWorkItems = async (workspaceSlug: string, customerId: string, workItemIds: string[], requestId?: string) => {
    await this.service.linkWorkItems(workspaceSlug, customerId, workItemIds, requestId);
    await this.afterLinkChange(workspaceSlug, customerId, workItemIds, !!requestId);
  };

  unlinkWorkItem = async (workspaceSlug: string, customerId: string, workItemId: string, requestId?: string) => {
    await this.service.unlinkWorkItem(workspaceSlug, customerId, workItemId, requestId);
    await this.afterLinkChange(workspaceSlug, customerId, [workItemId], true);
  };

  /** Reloads the lists a link change touches; ones not loaded yet stay unloaded. */
  private async afterLinkChange(workspaceSlug: string, customerId: string, workItemIds: string[], requests: boolean) {
    const reloads: Promise<unknown>[] = [];
    if (this.workItemsMap[customerId]) reloads.push(this.fetchWorkItems(workspaceSlug, customerId));
    if (requests && this.requestsMap[customerId]) reloads.push(this.fetchRequests(workspaceSlug, customerId));
    for (const workItemId of workItemIds) {
      if (this.workItemCustomersMap[workItemId]) reloads.push(this.fetchWorkItemCustomers(workspaceSlug, workItemId));
    }
    await Promise.all(reloads.map((reload) => reload.catch(() => undefined)));
  }

  fetchWorkItemCustomers = async (workspaceSlug: string, workItemId: string) => {
    const customers = await this.service.listForWorkItem(workspaceSlug, workItemId);
    runInAction(() => {
      this.workItemCustomersMap[workItemId] = customers;
      for (const customer of customers) this.customerMap[customer.id] = customer;
    });
    return customers;
  };

  linkCustomerToWorkItem = async (workspaceSlug: string, workItemId: string, customerId: string) => {
    await this.service.linkWorkItems(workspaceSlug, customerId, [workItemId]);
    await this.afterLinkChange(workspaceSlug, customerId, [workItemId], false);
    if (!this.workItemCustomersMap[workItemId]) await this.fetchWorkItemCustomers(workspaceSlug, workItemId);
  };

  unlinkCustomerFromWorkItem = async (workspaceSlug: string, workItemId: string, customerId: string) => {
    await this.service.unlinkWorkItem(workspaceSlug, customerId, workItemId);
    runInAction(() => {
      const customers = this.workItemCustomersMap[workItemId];
      if (customers) this.workItemCustomersMap[workItemId] = customers.filter((customer) => customer.id !== customerId);
    });
    await this.afterLinkChange(workspaceSlug, customerId, [], true);
  };
}
