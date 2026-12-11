/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { API_BASE_URL } from "@plane/constants";
import type {
  TProjectNexusFeatures,
  TWorkItemProperty,
  TWorkItemPropertyOption,
  TWorkItemPropertyOptionPayload,
  TWorkItemPropertyPayload,
  TWorkItemPropertyScalar,
  TWorkItemPropertyValue,
  TWorkItemRelationDefinition,
  TWorkItemRelationDefinitionPayload,
  TWorkItemRelationsByLabel,
  TWorkItemSchemaErrorCode,
  TWorkItemTemplate,
  TWorkItemTemplatePayload,
  TWorkItemType,
  TWorkItemTypePayload,
} from "@plane/types";
import { APIService } from "../api.service";

/** A refused or failed request. `code` is the API's refusal code when it sent one. */
export class WorkItemSchemaServiceError extends Error {
  readonly status: number;
  readonly code: TWorkItemSchemaErrorCode | string | null;
  readonly data: unknown;

  constructor(status: number, data: unknown) {
    const body = (data as { error?: unknown; detail?: unknown; code?: unknown } | undefined) ?? {};
    const message = typeof body.error === "string" ? body.error : typeof body.detail === "string" ? body.detail : "";
    super(message || `Request failed (${status || "network error"})`);
    this.name = "WorkItemSchemaServiceError";
    this.status = status;
    this.code = typeof body.code === "string" ? body.code : null;
    this.data = data;
  }
}

function toError(error: unknown): WorkItemSchemaServiceError {
  const response = (error as { response?: { status?: number; data?: unknown } } | undefined)?.response;
  return new WorkItemSchemaServiceError(response?.status ?? 0, response?.data);
}

type TPaginated<T> = { results: T[] };

/** A relation to add: a definition (or a built-in one's id) and the label it is added under. */
export type TAddWorkItemRelation = {
  definitionId: string;
  /** The definition's outward label, or its inward one to add the relation the other way round. */
  label: string;
  workItemIds: string[];
};

/**
 * Work item types, custom properties and their values, work item templates and relation definitions, through the
 * web app's session routes (the same paths as `/api/v1/`). Every failure is thrown as a `WorkItemSchemaServiceError`.
 *
 * The workspace owns the type and property catalogue (workspace admins write it); a project imports types from it.
 */
export class WorkItemSchemaService extends APIService {
  constructor(BASE_URL?: string) {
    super(BASE_URL || API_BASE_URL);
  }

  private ws(workspaceSlug: string) {
    return `/api/workspaces/${workspaceSlug}`;
  }

  private project(workspaceSlug: string, projectId: string) {
    return `${this.ws(workspaceSlug)}/projects/${projectId}`;
  }

  private workItem(workspaceSlug: string, projectId: string, workItemId: string) {
    return `${this.project(workspaceSlug, projectId)}/work-items/${workItemId}`;
  }

  private async call<T>(request: Promise<{ data: unknown } | undefined>): Promise<T> {
    try {
      const response = await request;
      return response?.data as T;
    } catch (error) {
      throw toError(error);
    }
  }

  // ------------------------------------------------------------------ types

  /** The workspace catalogue. Any workspace member. */
  async listWorkspaceTypes(workspaceSlug: string): Promise<TWorkItemType[]> {
    return this.call(this.get(`${this.ws(workspaceSlug)}/work-item-types/`));
  }

  /** The types imported into the project. Project members, guests included. */
  async listProjectTypes(workspaceSlug: string, projectId: string): Promise<TWorkItemType[]> {
    return this.call(this.get(`${this.project(workspaceSlug, projectId)}/work-item-types/`));
  }

  /** Workspace admins. `project_ids` imports the new type into those projects. */
  async createType(workspaceSlug: string, data: TWorkItemTypePayload): Promise<TWorkItemType> {
    return this.call(this.post(`${this.ws(workspaceSlug)}/work-item-types/`, data));
  }

  /** Workspace admins. */
  async updateType(workspaceSlug: string, typeId: string, data: TWorkItemTypePayload): Promise<TWorkItemType> {
    return this.call(this.patch(`${this.ws(workspaceSlug)}/work-item-types/${typeId}/`, data));
  }

  /** Workspace admins. Refused with `type_in_use` while work items have the type. */
  async deleteType(workspaceSlug: string, typeId: string): Promise<void> {
    await this.call(this.delete(`${this.ws(workspaceSlug)}/work-item-types/${typeId}/`));
  }

  /** Project admins. Answers the project's types after the import. */
  async importTypes(workspaceSlug: string, projectId: string, typeIds: string[]): Promise<TWorkItemType[]> {
    return this.call(
      this.post(`${this.project(workspaceSlug, projectId)}/import-work-item-types/`, { work_item_types: typeIds })
    );
  }

  /** Project admins. The workspace type stays; refused with `type_in_use` while the project's work items use it. */
  async removeTypeFromProject(workspaceSlug: string, projectId: string, typeId: string): Promise<void> {
    await this.call(this.delete(`${this.project(workspaceSlug, projectId)}/work-item-types/${typeId}/`));
  }

  async getProjectFeatures(workspaceSlug: string, projectId: string): Promise<TProjectNexusFeatures> {
    return this.call(this.get(`${this.project(workspaceSlug, projectId)}/features/`));
  }

  /** Project admins. */
  async updateProjectFeatures(
    workspaceSlug: string,
    projectId: string,
    data: Partial<TProjectNexusFeatures>
  ): Promise<TProjectNexusFeatures> {
    return this.call(this.patch(`${this.project(workspaceSlug, projectId)}/features/`, data));
  }

  // ------------------------------------------------------------------ properties

  /** The workspace's properties, each with the types it is attached to. Any workspace member. */
  async listWorkspaceProperties(workspaceSlug: string): Promise<TWorkItemProperty[]> {
    return this.call(this.get(`${this.ws(workspaceSlug)}/work-item-properties/`));
  }

  /** The properties of one type imported into the project. Project members, guests included. */
  async listTypeProperties(workspaceSlug: string, projectId: string, typeId: string): Promise<TWorkItemProperty[]> {
    return this.call(
      this.get(`${this.project(workspaceSlug, projectId)}/work-item-types/${typeId}/work-item-properties/`)
    );
  }

  /** Workspace admins. */
  async createProperty(workspaceSlug: string, data: TWorkItemPropertyPayload): Promise<TWorkItemProperty> {
    return this.call(this.post(`${this.ws(workspaceSlug)}/work-item-properties/`, data));
  }

  /** Workspace admins. */
  async updateProperty(
    workspaceSlug: string,
    propertyId: string,
    data: TWorkItemPropertyPayload
  ): Promise<TWorkItemProperty> {
    return this.call(this.patch(`${this.ws(workspaceSlug)}/work-item-properties/${propertyId}/`, data));
  }

  /** Workspace admins. Deletes its options and every value of it. */
  async deleteProperty(workspaceSlug: string, propertyId: string): Promise<void> {
    await this.call(this.delete(`${this.ws(workspaceSlug)}/work-item-properties/${propertyId}/`));
  }

  /** Workspace admins. */
  async attachProperties(workspaceSlug: string, typeId: string, propertyIds: string[]): Promise<void> {
    await this.call(
      this.post(`${this.ws(workspaceSlug)}/work-item-types/${typeId}/properties/`, { properties: propertyIds })
    );
  }

  /** Workspace admins. The property itself stays in the catalogue. */
  async detachProperty(workspaceSlug: string, typeId: string, propertyId: string): Promise<void> {
    await this.call(this.delete(`${this.ws(workspaceSlug)}/work-item-types/${typeId}/properties/${propertyId}/`));
  }

  /** Workspace admins. */
  async createOption(
    workspaceSlug: string,
    propertyId: string,
    data: TWorkItemPropertyOptionPayload
  ): Promise<TWorkItemPropertyOption> {
    return this.call(this.post(`${this.ws(workspaceSlug)}/work-item-properties/${propertyId}/options/`, data));
  }

  /** Workspace admins. */
  async updateOption(
    workspaceSlug: string,
    propertyId: string,
    optionId: string,
    data: TWorkItemPropertyOptionPayload
  ): Promise<TWorkItemPropertyOption> {
    return this.call(
      this.patch(`${this.ws(workspaceSlug)}/work-item-properties/${propertyId}/options/${optionId}/`, data)
    );
  }

  /** Workspace admins. Deletes the values that chose it. */
  async deleteOption(workspaceSlug: string, propertyId: string, optionId: string): Promise<void> {
    await this.call(this.delete(`${this.ws(workspaceSlug)}/work-item-properties/${propertyId}/options/${optionId}/`));
  }

  // ------------------------------------------------------------------ values

  /** Every stored value on the work item, one row per value. Anyone who can see the work item. */
  async listValues(workspaceSlug: string, projectId: string, workItemId: string): Promise<TWorkItemPropertyValue[]> {
    return this.call(this.get(`${this.workItem(workspaceSlug, projectId, workItemId)}/work-item-property-values/`));
  }

  /**
   * Sets the property on the work item (project members and admins): one scalar, or a list for a multi-value
   * property, which replaces every value it had.
   */
  async setValue(
    workspaceSlug: string,
    projectId: string,
    workItemId: string,
    propertyId: string,
    value: TWorkItemPropertyScalar | TWorkItemPropertyScalar[]
  ): Promise<TWorkItemPropertyValue | TWorkItemPropertyValue[]> {
    return this.call(
      this.post(`${this.workItem(workspaceSlug, projectId, workItemId)}/work-item-properties/${propertyId}/values/`, {
        value,
      })
    );
  }

  /** Clears the property on the work item. */
  async deleteValue(workspaceSlug: string, projectId: string, workItemId: string, propertyId: string): Promise<void> {
    await this.call(
      this.delete(`${this.workItem(workspaceSlug, projectId, workItemId)}/work-item-properties/${propertyId}/values/`)
    );
  }

  // ------------------------------------------------------------------ templates

  private templatesPath(workspaceSlug: string, projectId: string | null) {
    return projectId
      ? `${this.project(workspaceSlug, projectId)}/workitems/templates/`
      : `${this.ws(workspaceSlug)}/workitems/templates/`;
  }

  /**
   * With `projectId`, that project's templates (project members); without, the workspace's own and those of every
   * project the caller belongs to (`project` tells them apart).
   */
  async listTemplates(workspaceSlug: string, projectId: string | null = null): Promise<TWorkItemTemplate[]> {
    return this.call(this.get(this.templatesPath(workspaceSlug, projectId)));
  }

  /** A project template (project admins), or a workspace one when `projectId` is null (workspace admins). */
  async createTemplate(
    workspaceSlug: string,
    projectId: string | null,
    data: TWorkItemTemplatePayload
  ): Promise<TWorkItemTemplate> {
    return this.call(this.post(this.templatesPath(workspaceSlug, projectId), data));
  }

  /** `template_data` is merged into what is stored: a key left out keeps its value. */
  async updateTemplate(
    workspaceSlug: string,
    projectId: string | null,
    templateId: string,
    data: TWorkItemTemplatePayload
  ): Promise<TWorkItemTemplate> {
    return this.call(this.patch(`${this.templatesPath(workspaceSlug, projectId)}${templateId}/`, data));
  }

  async deleteTemplate(workspaceSlug: string, projectId: string | null, templateId: string): Promise<void> {
    await this.call(this.delete(`${this.templatesPath(workspaceSlug, projectId)}${templateId}/`));
  }

  // ------------------------------------------------------------------ relation definitions and relations

  /** The built-in relations first, then the workspace's own. Any workspace member. */
  async listRelationDefinitions(workspaceSlug: string): Promise<TWorkItemRelationDefinition[]> {
    const page = await this.call<TPaginated<TWorkItemRelationDefinition>>(
      this.get(`${this.ws(workspaceSlug)}/work-item-relation-definitions/`, { params: { per_page: 100 } })
    );
    return page?.results ?? [];
  }

  /** Workspace admins. */
  async createRelationDefinition(
    workspaceSlug: string,
    data: TWorkItemRelationDefinitionPayload
  ): Promise<TWorkItemRelationDefinition> {
    return this.call(this.post(`${this.ws(workspaceSlug)}/work-item-relation-definitions/`, data));
  }

  /** Workspace admins. */
  async updateRelationDefinition(
    workspaceSlug: string,
    definitionId: string,
    data: TWorkItemRelationDefinitionPayload
  ): Promise<TWorkItemRelationDefinition> {
    return this.call(this.patch(`${this.ws(workspaceSlug)}/work-item-relation-definitions/${definitionId}/`, data));
  }

  /** Workspace admins. Removes every relation of it. */
  async deleteRelationDefinition(workspaceSlug: string, definitionId: string): Promise<void> {
    await this.call(this.delete(`${this.ws(workspaceSlug)}/work-item-relation-definitions/${definitionId}/`));
  }

  /** The work item's relations by label (built-in and custom). Anyone who can see the work item. */
  async listRelations(
    workspaceSlug: string,
    projectId: string,
    workItemId: string
  ): Promise<TWorkItemRelationsByLabel> {
    return this.call(this.get(`${this.workItem(workspaceSlug, projectId, workItemId)}/work-item-relations/`));
  }

  /** Project members and admins. */
  async addRelation(workspaceSlug: string, projectId: string, workItemId: string, data: TAddWorkItemRelation) {
    return this.call(
      this.post(`${this.workItem(workspaceSlug, projectId, workItemId)}/work-item-relations/`, {
        relation_definition_id: data.definitionId,
        relation_definition_type: data.label,
        work_item_ids: data.workItemIds,
      })
    );
  }

  /** Removes the one relation of `definitionId` between the two work items. */
  async removeRelation(
    workspaceSlug: string,
    projectId: string,
    workItemId: string,
    relatedWorkItemId: string,
    definitionId: string
  ): Promise<void> {
    await this.call(
      this.delete(
        `${this.workItem(workspaceSlug, projectId, workItemId)}/work-item-relations/${relatedWorkItemId}/`,
        undefined,
        { params: { relation_definition_id: definitionId } }
      )
    );
  }
}
