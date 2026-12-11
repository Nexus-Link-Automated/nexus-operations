/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { Mock } from "vitest";
import { vi } from "vitest";
import { EUserPermissions } from "@plane/constants";
import type {
  TWorkItemProperty,
  TWorkItemPropertyOption,
  TWorkItemRelationDefinition,
  TWorkItemTemplate,
  TWorkItemType,
} from "@plane/types";
import type { TWorkItemSchemaStoreService } from "@/store/work-item-schema.store";

/** Test data and fakes shared by the work item schema store and component tests. */

export const makeType = (id: string, overrides: Partial<TWorkItemType> = {}): TWorkItemType => ({
  id,
  name: `Type ${id}`,
  description: "",
  logo_props: {},
  is_epic: false,
  is_default: false,
  is_active: true,
  level: 0,
  project_ids: [],
  workspace: "ws",
  created_at: null,
  updated_at: null,
  ...overrides,
});

export const makeOption = (id: string, overrides: Partial<TWorkItemPropertyOption> = {}): TWorkItemPropertyOption => ({
  id,
  name: `Option ${id}`,
  description: "",
  sort_order: 65535,
  is_active: true,
  is_default: false,
  property: "p",
  parent: null,
  logo_props: {},
  ...overrides,
});

export const makeProperty = (id: string, overrides: Partial<TWorkItemProperty> = {}): TWorkItemProperty => ({
  id,
  name: id,
  display_name: `Property ${id}`,
  description: "",
  sort_order: 65535,
  property_type: "TEXT",
  relation_type: null,
  is_required: false,
  default_value: [],
  settings: {},
  is_active: true,
  is_multi: false,
  issue_type_ids: [],
  options: null,
  logo_props: {},
  workspace: "ws",
  ...overrides,
});

export const makeTemplate = (id: string, overrides: Partial<TWorkItemTemplate> = {}): TWorkItemTemplate => ({
  id,
  name: `Template ${id}`,
  description: "",
  short_description: "",
  description_html: "",
  template_data: {},
  template_type: "WORK_ITEM",
  logo_props: {},
  project: null,
  workspace: "ws",
  created_at: null,
  updated_at: null,
  ...overrides,
});

export const makeDefinition = (
  id: string,
  overrides: Partial<TWorkItemRelationDefinition> = {}
): TWorkItemRelationDefinition => ({
  id,
  name: `Definition ${id}`,
  outward: `out ${id}`,
  inward: `in ${id}`,
  is_default: false,
  is_active: true,
  color: "",
  sort_order: 65535,
  ...overrides,
});

/** The fake service: every method a `vi.fn()` the test can inspect or re-program. */
export type TFakeSchemaService = { [K in keyof TWorkItemSchemaStoreService]: Mock<TWorkItemSchemaStoreService[K]> };

export const fakeSchemaService = (overrides: Partial<Record<keyof TWorkItemSchemaStoreService, unknown>> = {}) =>
  ({
    listWorkspaceTypes: vi.fn().mockResolvedValue([]),
    listProjectTypes: vi.fn().mockResolvedValue([]),
    createType: vi.fn(),
    updateType: vi.fn(),
    deleteType: vi.fn().mockResolvedValue(undefined),
    importTypes: vi.fn().mockResolvedValue([]),
    removeTypeFromProject: vi.fn().mockResolvedValue(undefined),
    getProjectFeatures: vi.fn().mockResolvedValue({ work_item_types: false }),
    updateProjectFeatures: vi.fn().mockResolvedValue({ work_item_types: true }),
    listWorkspaceProperties: vi.fn().mockResolvedValue([]),
    listTypeProperties: vi.fn().mockResolvedValue([]),
    createProperty: vi.fn(),
    updateProperty: vi.fn(),
    deleteProperty: vi.fn().mockResolvedValue(undefined),
    attachProperties: vi.fn().mockResolvedValue(undefined),
    detachProperty: vi.fn().mockResolvedValue(undefined),
    createOption: vi.fn(),
    updateOption: vi.fn(),
    deleteOption: vi.fn().mockResolvedValue(undefined),
    listValues: vi.fn().mockResolvedValue([]),
    setValue: vi.fn(),
    deleteValue: vi.fn().mockResolvedValue(undefined),
    listTemplates: vi.fn().mockResolvedValue([]),
    createTemplate: vi.fn(),
    updateTemplate: vi.fn(),
    deleteTemplate: vi.fn().mockResolvedValue(undefined),
    listRelationDefinitions: vi.fn().mockResolvedValue([]),
    createRelationDefinition: vi.fn(),
    updateRelationDefinition: vi.fn(),
    deleteRelationDefinition: vi.fn().mockResolvedValue(undefined),
    listRelations: vi.fn().mockResolvedValue({}),
    addRelation: vi.fn().mockResolvedValue([]),
    removeRelation: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  }) as TFakeSchemaService;

export type TRole = "admin" | "member" | "guest" | "none";

const ROLE_VALUE: Record<TRole, number | undefined> = {
  admin: EUserPermissions.ADMIN,
  member: EUserPermissions.MEMBER,
  guest: EUserPermissions.GUEST,
  none: undefined,
};

/** The permission store fields `useWorkItemSchemaAccess` reads, for project p1 of workspace "acme". */
export const permissionsFor = (projectRole: TRole, workspaceRole: TRole = "member") => ({
  workspaceProjectsPermissions: { acme: ROLE_VALUE[projectRole] ? { p1: ROLE_VALUE[projectRole] } : {} },
  getWorkspaceRoleByWorkspaceSlug: () => ROLE_VALUE[workspaceRole],
});
