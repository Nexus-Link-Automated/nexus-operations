/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { Mock } from "vitest";
import { vi } from "vitest";
import type {
  TCustomer,
  TCustomerProperty,
  TCustomerPropertyOption,
  TCustomerRequest,
  TCustomerWorkItem,
} from "@plane/types";
import type { TCustomerStoreService } from "@/store/customer.store";

/** Test data and fakes shared by the customer store and component tests. */

export const makeCustomer = (id: string, overrides: Partial<TCustomer> = {}): TCustomer => ({
  id,
  workspace: "ws",
  name: `Customer ${id}`,
  description: {},
  description_html: "<p></p>",
  description_stripped: null,
  email: null,
  website_url: null,
  logo_props: {},
  logo_asset: null,
  logo_url: null,
  domain: null,
  employees: null,
  stage: null,
  contract_status: null,
  revenue: null,
  external_source: null,
  external_id: null,
  customer_request_count: 0,
  archived_at: null,
  created_at: "2026-12-01T10:00:00Z",
  updated_at: "2026-12-01T10:00:00Z",
  created_by: "me",
  updated_by: "me",
  ...overrides,
});

export const makeOption = (id: string, name: string, property = "p1"): TCustomerPropertyOption => ({
  id,
  name,
  description: null,
  sort_order: 0,
  is_active: true,
  is_default: false,
  property,
});

export const makeProperty = (id: string, overrides: Partial<TCustomerProperty> = {}): TCustomerProperty => ({
  id,
  workspace: "ws",
  name: id,
  display_name: `Property ${id}`,
  description: null,
  sort_order: 0,
  property_type: "TEXT",
  relation_type: null,
  is_required: false,
  is_multi: false,
  is_active: true,
  default_value: [],
  settings: {},
  options: [],
  created_at: "2026-12-01T10:00:00Z",
  updated_at: "2026-12-01T10:00:00Z",
  ...overrides,
});

export const makeRequest = (id: string, overrides: Partial<TCustomerRequest> = {}): TCustomerRequest => ({
  id,
  workspace: "ws",
  customer: "c1",
  name: `Request ${id}`,
  description: {},
  description_html: "<p></p>",
  description_stripped: null,
  link: null,
  work_item_ids: [],
  attachment_count: 0,
  archived_at: null,
  created_at: "2026-12-01T10:00:00Z",
  updated_at: "2026-12-01T10:00:00Z",
  created_by: "me",
  ...overrides,
});

export const makeWorkItem = (id: string, overrides: Partial<TCustomerWorkItem> = {}): TCustomerWorkItem => ({
  id,
  name: `Work item ${id}`,
  state_id: "s1",
  state__name: "Todo",
  state__group: "unstarted",
  state__color: "#888888",
  priority: "none",
  sequence_id: 7,
  project_id: "p1",
  project__identifier: "NX",
  created_at: "2026-12-01T10:00:00Z",
  updated_at: "2026-12-01T10:00:00Z",
  ...overrides,
});

/** The fake service: every method a `vi.fn()` the test can inspect or re-program. */
export type TFakeCustomerService = { [K in keyof TCustomerStoreService]: Mock<TCustomerStoreService[K]> };

export const fakeCustomerService = (overrides: Partial<TCustomerStoreService> = {}): TFakeCustomerService =>
  ({
    list: vi.fn().mockResolvedValue({
      results: [],
      total_count: 0,
      total_pages: 0,
      next_page_results: false,
      prev_page_results: false,
    }),
    listForWorkItem: vi.fn().mockResolvedValue([]),
    retrieve: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    remove: vi.fn().mockResolvedValue(undefined),
    listProperties: vi.fn().mockResolvedValue([]),
    createProperty: vi.fn(),
    updateProperty: vi.fn(),
    removeProperty: vi.fn().mockResolvedValue(undefined),
    removePropertyOption: vi.fn().mockResolvedValue(undefined),
    getValues: vi.fn().mockResolvedValue({}),
    setValues: vi
      .fn()
      .mockImplementation(async (_slug: string, _id: string, values: Record<string, string[]>) => values),
    listRequests: vi.fn().mockResolvedValue([]),
    createRequest: vi.fn(),
    updateRequest: vi.fn(),
    removeRequest: vi.fn().mockResolvedValue(undefined),
    convertRequest: vi.fn(),
    listWorkItems: vi.fn().mockResolvedValue([]),
    linkWorkItems: vi.fn().mockResolvedValue(undefined),
    unlinkWorkItem: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  }) as TFakeCustomerService;

/** A page answer for `list`. */
export const listPage = (results: TCustomer[], total = results.length, totalPages = 1) => ({
  results,
  total_count: total,
  total_pages: totalPages,
  next_page_results: false,
  prev_page_results: false,
});
