/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { action, makeObservable, observable, runInAction } from "mobx";
import { WorkItemSchemaService, WorkItemSchemaServiceError } from "@plane/services";
import type { TAddWorkItemRelation } from "@plane/services";
import type {
  TProjectNexusFeatures,
  TWorkItemProperty,
  TWorkItemPropertyInput,
  TWorkItemPropertyOption,
  TWorkItemPropertyOptionPayload,
  TWorkItemPropertyPayload,
  TWorkItemPropertyScalar,
  TWorkItemPropertyValue,
  TWorkItemRelationDefinition,
  TWorkItemRelationDefinitionPayload,
  TWorkItemRelationsByLabel,
  TWorkItemTemplate,
  TWorkItemTemplatePayload,
  TWorkItemType,
  TWorkItemTypePayload,
} from "@plane/types";
import { isEmptyInput, toApiValue, valuesFromRows } from "@/components/work-item-schema/helpers";

/** The REST calls the store makes. `WorkItemSchemaService` in the app; a fake in tests. */
export type TWorkItemSchemaStoreService = Pick<
  WorkItemSchemaService,
  | "listWorkspaceTypes"
  | "listProjectTypes"
  | "createType"
  | "updateType"
  | "deleteType"
  | "importTypes"
  | "removeTypeFromProject"
  | "getProjectFeatures"
  | "updateProjectFeatures"
  | "listWorkspaceProperties"
  | "listTypeProperties"
  | "createProperty"
  | "updateProperty"
  | "deleteProperty"
  | "attachProperties"
  | "detachProperty"
  | "createOption"
  | "updateOption"
  | "deleteOption"
  | "listValues"
  | "setValue"
  | "deleteValue"
  | "listTemplates"
  | "createTemplate"
  | "updateTemplate"
  | "deleteTemplate"
  | "listRelationDefinitions"
  | "createRelationDefinition"
  | "updateRelationDefinition"
  | "deleteRelationDefinition"
  | "listRelations"
  | "addRelation"
  | "removeRelation"
>;

/** A value the API refused, by property id. */
export type TValueSaveFailures = Record<string, WorkItemSchemaServiceError>;

const byOrder = <T extends { sort_order: number }>(rows: T[]) =>
  // oxlint-disable-next-line unicorn/no-array-sort -- sorts a fresh copy; the web app's TS lib (ES2022) has no toSorted
  [...rows].sort((a, b) => a.sort_order - b.sort_order);

const asList = <T>(value: T | T[]): T[] => (Array.isArray(value) ? value : [value]);

export interface IWorkItemSchemaStore {
  /** Workspace slug → the type catalogue. */
  workspaceTypes: Record<string, TWorkItemType[]>;
  /** Project id → the types imported into it. */
  projectTypes: Record<string, TWorkItemType[]>;
  /** Project id → its feature switches. */
  projectFeatures: Record<string, TProjectNexusFeatures>;
  /** Workspace slug → the property catalogue, in display order. */
  workspaceProperties: Record<string, TWorkItemProperty[]>;
  /** Type id → its properties, in display order. */
  typeProperties: Record<string, TWorkItemProperty[]>;
  /** Work item id → property id → its stored values. */
  values: Record<string, Record<string, TWorkItemPropertyScalar[]>>;
  /** Workspace slug → the workspace's templates and those of the caller's projects. */
  workspaceTemplates: Record<string, TWorkItemTemplate[]>;
  /** Project id → its own templates. */
  projectTemplates: Record<string, TWorkItemTemplate[]>;
  /** Workspace slug → its relation definitions, built-in ones first. */
  relationDefinitions: Record<string, TWorkItemRelationDefinition[]>;
  /** Work item id → its relations by label. */
  relations: Record<string, TWorkItemRelationsByLabel>;

  getProjectTypes: (projectId: string | null | undefined) => TWorkItemType[] | undefined;
  /** Whether the project uses work item types: switched on and with at least one active type. */
  isTypesEnabled: (projectId: string | null | undefined) => boolean;
  getTypeProperties: (typeId: string | null | undefined) => TWorkItemProperty[] | undefined;
  getValues: (workItemId: string | null | undefined) => Record<string, TWorkItemPropertyScalar[]> | undefined;

  fetchWorkspaceTypes: (workspaceSlug: string) => Promise<TWorkItemType[]>;
  fetchProjectTypes: (workspaceSlug: string, projectId: string) => Promise<TWorkItemType[]>;
  fetchProjectFeatures: (workspaceSlug: string, projectId: string) => Promise<TProjectNexusFeatures>;
  setTypesEnabled: (workspaceSlug: string, projectId: string, enabled: boolean) => Promise<TProjectNexusFeatures>;
  /** Creates a type in the catalogue and, with `projectId`, imports it into that project. */
  createType: (workspaceSlug: string, data: TWorkItemTypePayload, projectId?: string) => Promise<TWorkItemType>;
  updateType: (workspaceSlug: string, typeId: string, data: TWorkItemTypePayload) => Promise<TWorkItemType>;
  deleteType: (workspaceSlug: string, typeId: string) => Promise<void>;
  importTypes: (workspaceSlug: string, projectId: string, typeIds: string[]) => Promise<TWorkItemType[]>;
  removeTypeFromProject: (workspaceSlug: string, projectId: string, typeId: string) => Promise<void>;

  fetchWorkspaceProperties: (workspaceSlug: string) => Promise<TWorkItemProperty[]>;
  fetchTypeProperties: (workspaceSlug: string, projectId: string, typeId: string) => Promise<TWorkItemProperty[]>;
  /** Creates a property in the catalogue and attaches it to `typeId`. */
  createProperty: (workspaceSlug: string, typeId: string, data: TWorkItemPropertyPayload) => Promise<TWorkItemProperty>;
  updateProperty: (
    workspaceSlug: string,
    propertyId: string,
    data: TWorkItemPropertyPayload
  ) => Promise<TWorkItemProperty>;
  deleteProperty: (workspaceSlug: string, propertyId: string) => Promise<void>;
  attachProperties: (workspaceSlug: string, typeId: string, propertyIds: string[]) => Promise<void>;
  detachProperty: (workspaceSlug: string, typeId: string, propertyId: string) => Promise<void>;
  createOption: (
    workspaceSlug: string,
    propertyId: string,
    data: TWorkItemPropertyOptionPayload
  ) => Promise<TWorkItemPropertyOption>;
  updateOption: (
    workspaceSlug: string,
    propertyId: string,
    optionId: string,
    data: TWorkItemPropertyOptionPayload
  ) => Promise<TWorkItemPropertyOption>;
  deleteOption: (workspaceSlug: string, propertyId: string, optionId: string) => Promise<void>;
  /** Moves the property one place up (-1) or down (+1) among the type's properties. */
  moveProperty: (workspaceSlug: string, typeId: string, propertyId: string, direction: -1 | 1) => Promise<void>;

  fetchValues: (
    workspaceSlug: string,
    projectId: string,
    workItemId: string
  ) => Promise<Record<string, TWorkItemPropertyScalar[]>>;
  /** Sets one property on the work item; an empty input clears it. Throws the API's refusal. */
  setValue: (
    workspaceSlug: string,
    projectId: string,
    workItemId: string,
    property: TWorkItemProperty,
    input: TWorkItemPropertyInput
  ) => Promise<void>;
  /** Sets every non-empty value (a new work item's); returns the ones the API refused instead of throwing. */
  saveValues: (
    workspaceSlug: string,
    projectId: string,
    workItemId: string,
    properties: TWorkItemProperty[],
    inputs: Record<string, TWorkItemPropertyInput>
  ) => Promise<TValueSaveFailures>;

  fetchTemplates: (workspaceSlug: string) => Promise<TWorkItemTemplate[]>;
  fetchProjectTemplates: (workspaceSlug: string, projectId: string) => Promise<TWorkItemTemplate[]>;
  /** Templates for the create dialog in `projectId`: the workspace's own and the project's. */
  getTemplatesForProject: (workspaceSlug: string, projectId: string | null | undefined) => TWorkItemTemplate[];
  createTemplate: (
    workspaceSlug: string,
    projectId: string | null,
    data: TWorkItemTemplatePayload
  ) => Promise<TWorkItemTemplate>;
  updateTemplate: (
    workspaceSlug: string,
    projectId: string | null,
    templateId: string,
    data: TWorkItemTemplatePayload
  ) => Promise<TWorkItemTemplate>;
  deleteTemplate: (workspaceSlug: string, projectId: string | null, templateId: string) => Promise<void>;

  fetchRelationDefinitions: (workspaceSlug: string) => Promise<TWorkItemRelationDefinition[]>;
  /** The workspace's own active definitions (not the built-in ones the stock relations widget shows). */
  getCustomRelationDefinitions: (workspaceSlug: string) => TWorkItemRelationDefinition[];
  createRelationDefinition: (
    workspaceSlug: string,
    data: TWorkItemRelationDefinitionPayload
  ) => Promise<TWorkItemRelationDefinition>;
  updateRelationDefinition: (
    workspaceSlug: string,
    definitionId: string,
    data: TWorkItemRelationDefinitionPayload
  ) => Promise<TWorkItemRelationDefinition>;
  deleteRelationDefinition: (workspaceSlug: string, definitionId: string) => Promise<void>;
  fetchRelations: (workspaceSlug: string, projectId: string, workItemId: string) => Promise<TWorkItemRelationsByLabel>;
  addRelation: (
    workspaceSlug: string,
    projectId: string,
    workItemId: string,
    data: TAddWorkItemRelation
  ) => Promise<void>;
  removeRelation: (
    workspaceSlug: string,
    projectId: string,
    workItemId: string,
    relatedWorkItemId: string,
    definitionId: string
  ) => Promise<void>;
}

/**
 * Work item types, custom properties and values, templates and relation definitions. Every action throws the API's
 * refusal as a `WorkItemSchemaServiceError` for the caller to show, except `saveValues`, which reports them.
 */
export class WorkItemSchemaStore implements IWorkItemSchemaStore {
  workspaceTypes: Record<string, TWorkItemType[]> = {};
  projectTypes: Record<string, TWorkItemType[]> = {};
  projectFeatures: Record<string, TProjectNexusFeatures> = {};
  workspaceProperties: Record<string, TWorkItemProperty[]> = {};
  typeProperties: Record<string, TWorkItemProperty[]> = {};
  values: Record<string, Record<string, TWorkItemPropertyScalar[]>> = {};
  workspaceTemplates: Record<string, TWorkItemTemplate[]> = {};
  projectTemplates: Record<string, TWorkItemTemplate[]> = {};
  relationDefinitions: Record<string, TWorkItemRelationDefinition[]> = {};
  relations: Record<string, TWorkItemRelationsByLabel> = {};

  private service: TWorkItemSchemaStoreService;

  constructor({ service }: { service?: TWorkItemSchemaStoreService } = {}) {
    this.service = service ?? new WorkItemSchemaService();
    makeObservable(this, {
      workspaceTypes: observable,
      projectTypes: observable,
      projectFeatures: observable,
      workspaceProperties: observable,
      typeProperties: observable,
      values: observable,
      workspaceTemplates: observable,
      projectTemplates: observable,
      relationDefinitions: observable,
      relations: observable,
      fetchWorkspaceTypes: action,
      fetchProjectTypes: action,
      fetchProjectFeatures: action,
      setTypesEnabled: action,
      createType: action,
      updateType: action,
      deleteType: action,
      importTypes: action,
      removeTypeFromProject: action,
      fetchWorkspaceProperties: action,
      fetchTypeProperties: action,
      createProperty: action,
      updateProperty: action,
      deleteProperty: action,
      attachProperties: action,
      detachProperty: action,
      createOption: action,
      updateOption: action,
      deleteOption: action,
      moveProperty: action,
      fetchValues: action,
      setValue: action,
      saveValues: action,
      fetchTemplates: action,
      fetchProjectTemplates: action,
      createTemplate: action,
      updateTemplate: action,
      deleteTemplate: action,
      fetchRelationDefinitions: action,
      createRelationDefinition: action,
      updateRelationDefinition: action,
      deleteRelationDefinition: action,
      fetchRelations: action,
      addRelation: action,
      removeRelation: action,
    });
  }

  // ------------------------------------------------------------------ getters

  getProjectTypes = (projectId: string | null | undefined) => (projectId ? this.projectTypes[projectId] : undefined);

  isTypesEnabled = (projectId: string | null | undefined) => {
    if (!projectId) return false;
    const features = this.projectFeatures[projectId];
    const types = this.projectTypes[projectId];
    return !!features?.work_item_types && !!types?.some((t) => t.is_active);
  };

  getTypeProperties = (typeId: string | null | undefined) => (typeId ? this.typeProperties[typeId] : undefined);

  getValues = (workItemId: string | null | undefined) => (workItemId ? this.values[workItemId] : undefined);

  getTemplatesForProject = (workspaceSlug: string, projectId: string | null | undefined) =>
    (this.workspaceTemplates[workspaceSlug] ?? []).filter((t) => t.project === null || t.project === projectId);

  getCustomRelationDefinitions = (workspaceSlug: string) =>
    (this.relationDefinitions[workspaceSlug] ?? []).filter((d) => !d.is_built_in && d.is_active);

  // ------------------------------------------------------------------ types

  /** Refreshes every loaded view of `type`: the catalogue and each project it is (or was) imported into. */
  private putType(workspaceSlug: string, type: TWorkItemType) {
    const list = this.workspaceTypes[workspaceSlug] ?? [];
    this.workspaceTypes[workspaceSlug] = list.some((t) => t.id === type.id)
      ? list.map((t) => (t.id === type.id ? type : t))
      : [...list, type];
    for (const [projectId, types] of Object.entries(this.projectTypes)) {
      const imported = type.project_ids.includes(projectId);
      const listed = types.some((t) => t.id === type.id);
      if (imported && listed) this.projectTypes[projectId] = types.map((t) => (t.id === type.id ? type : t));
      else if (imported) this.projectTypes[projectId] = [...types, type];
      else if (listed) this.projectTypes[projectId] = types.filter((t) => t.id !== type.id);
    }
  }

  fetchWorkspaceTypes = async (workspaceSlug: string) => {
    const types = await this.service.listWorkspaceTypes(workspaceSlug);
    runInAction(() => {
      this.workspaceTypes[workspaceSlug] = types;
    });
    return types;
  };

  fetchProjectTypes = async (workspaceSlug: string, projectId: string) => {
    const types = await this.service.listProjectTypes(workspaceSlug, projectId);
    runInAction(() => {
      this.projectTypes[projectId] = types;
    });
    return types;
  };

  fetchProjectFeatures = async (workspaceSlug: string, projectId: string) => {
    const features = await this.service.getProjectFeatures(workspaceSlug, projectId);
    runInAction(() => {
      this.projectFeatures[projectId] = features;
    });
    return features;
  };

  setTypesEnabled = async (workspaceSlug: string, projectId: string, enabled: boolean) => {
    const features = await this.service.updateProjectFeatures(workspaceSlug, projectId, { work_item_types: enabled });
    runInAction(() => {
      this.projectFeatures[projectId] = features;
    });
    return features;
  };

  createType = async (workspaceSlug: string, data: TWorkItemTypePayload, projectId?: string) => {
    const type = await this.service.createType(workspaceSlug, projectId ? { ...data, project_ids: [projectId] } : data);
    runInAction(() => {
      this.putType(workspaceSlug, type);
      if (projectId && this.projectFeatures[projectId]) this.projectFeatures[projectId].work_item_types = true;
    });
    return type;
  };

  updateType = async (workspaceSlug: string, typeId: string, data: TWorkItemTypePayload) => {
    const type = await this.service.updateType(workspaceSlug, typeId, data);
    runInAction(() => this.putType(workspaceSlug, type));
    return type;
  };

  deleteType = async (workspaceSlug: string, typeId: string) => {
    await this.service.deleteType(workspaceSlug, typeId);
    runInAction(() => {
      this.workspaceTypes[workspaceSlug] = (this.workspaceTypes[workspaceSlug] ?? []).filter((t) => t.id !== typeId);
      for (const [projectId, types] of Object.entries(this.projectTypes))
        this.projectTypes[projectId] = types.filter((t) => t.id !== typeId);
      delete this.typeProperties[typeId];
    });
  };

  importTypes = async (workspaceSlug: string, projectId: string, typeIds: string[]) => {
    const types = await this.service.importTypes(workspaceSlug, projectId, typeIds);
    runInAction(() => {
      this.projectTypes[projectId] = types;
      // The API switches types on for a project it imports into.
      if (this.projectFeatures[projectId]) this.projectFeatures[projectId].work_item_types = true;
      for (const type of types) this.putType(workspaceSlug, type);
    });
    return types;
  };

  removeTypeFromProject = async (workspaceSlug: string, projectId: string, typeId: string) => {
    await this.service.removeTypeFromProject(workspaceSlug, projectId, typeId);
    runInAction(() => {
      this.projectTypes[projectId] = (this.projectTypes[projectId] ?? []).filter((t) => t.id !== typeId);
      const listed = this.workspaceTypes[workspaceSlug];
      if (listed)
        this.workspaceTypes[workspaceSlug] = listed.map((t) =>
          t.id === typeId ? { ...t, project_ids: t.project_ids.filter((id) => id !== projectId) } : t
        );
    });
  };

  // ------------------------------------------------------------------ properties

  /** Puts a created or changed property into the catalogue and into each loaded type's list it belongs to. */
  private putProperty(workspaceSlug: string, property: TWorkItemProperty) {
    const list = this.workspaceProperties[workspaceSlug];
    if (list)
      this.workspaceProperties[workspaceSlug] = byOrder(
        list.some((p) => p.id === property.id)
          ? list.map((p) => (p.id === property.id ? property : p))
          : [...list, property]
      );
    for (const [typeId, props] of Object.entries(this.typeProperties)) {
      const attached = property.issue_type_ids.includes(typeId);
      const listed = props.some((p) => p.id === property.id);
      if (attached && listed)
        this.typeProperties[typeId] = byOrder(props.map((p) => (p.id === property.id ? property : p)));
      else if (attached) this.typeProperties[typeId] = byOrder([...props, property]);
      else if (listed) this.typeProperties[typeId] = props.filter((p) => p.id !== property.id);
    }
  }

  private findProperty(propertyId: string): TWorkItemProperty | undefined {
    for (const list of [...Object.values(this.workspaceProperties), ...Object.values(this.typeProperties)]) {
      const found = list.find((p) => p.id === propertyId);
      if (found) return found;
    }
    return undefined;
  }

  fetchWorkspaceProperties = async (workspaceSlug: string) => {
    const properties = byOrder(await this.service.listWorkspaceProperties(workspaceSlug));
    runInAction(() => {
      this.workspaceProperties[workspaceSlug] = properties;
    });
    return properties;
  };

  fetchTypeProperties = async (workspaceSlug: string, projectId: string, typeId: string) => {
    const properties = byOrder(await this.service.listTypeProperties(workspaceSlug, projectId, typeId));
    runInAction(() => {
      this.typeProperties[typeId] = properties;
    });
    return properties;
  };

  createProperty = async (workspaceSlug: string, typeId: string, data: TWorkItemPropertyPayload) => {
    // Placed after the type's current properties.
    const last = this.typeProperties[typeId]?.at(-1)?.sort_order;
    const created = await this.service.createProperty(workspaceSlug, {
      ...data,
      ...(data.sort_order === undefined && last !== undefined ? { sort_order: last + 1000 } : {}),
    });
    await this.service.attachProperties(workspaceSlug, typeId, [created.id]);
    const property = { ...created, issue_type_ids: [...new Set([...created.issue_type_ids, typeId])] };
    runInAction(() => this.putProperty(workspaceSlug, property));
    return property;
  };

  updateProperty = async (workspaceSlug: string, propertyId: string, data: TWorkItemPropertyPayload) => {
    const property = await this.service.updateProperty(workspaceSlug, propertyId, data);
    runInAction(() => this.putProperty(workspaceSlug, property));
    return property;
  };

  deleteProperty = async (workspaceSlug: string, propertyId: string) => {
    await this.service.deleteProperty(workspaceSlug, propertyId);
    runInAction(() => {
      if (this.workspaceProperties[workspaceSlug])
        this.workspaceProperties[workspaceSlug] = this.workspaceProperties[workspaceSlug].filter(
          (p) => p.id !== propertyId
        );
      for (const [typeId, props] of Object.entries(this.typeProperties))
        this.typeProperties[typeId] = props.filter((p) => p.id !== propertyId);
      for (const values of Object.values(this.values)) delete values[propertyId];
    });
  };

  attachProperties = async (workspaceSlug: string, typeId: string, propertyIds: string[]) => {
    await this.service.attachProperties(workspaceSlug, typeId, propertyIds);
    runInAction(() => {
      for (const id of propertyIds) {
        const property = this.findProperty(id);
        if (property)
          this.putProperty(workspaceSlug, {
            ...property,
            issue_type_ids: [...new Set([...property.issue_type_ids, typeId])],
          });
      }
    });
  };

  detachProperty = async (workspaceSlug: string, typeId: string, propertyId: string) => {
    await this.service.detachProperty(workspaceSlug, typeId, propertyId);
    runInAction(() => {
      const property = this.findProperty(propertyId);
      if (property)
        this.putProperty(workspaceSlug, {
          ...property,
          issue_type_ids: property.issue_type_ids.filter((id) => id !== typeId),
        });
    });
  };

  /** Applies `change` to the property's options wherever the property is loaded. */
  private changeOptions(propertyId: string, change: (options: TWorkItemPropertyOption[]) => TWorkItemPropertyOption[]) {
    const update = (list: TWorkItemProperty[]) =>
      list.map((p) => (p.id === propertyId ? { ...p, options: byOrder(change(p.options ?? [])) } : p));
    for (const [slug, list] of Object.entries(this.workspaceProperties)) this.workspaceProperties[slug] = update(list);
    for (const [typeId, list] of Object.entries(this.typeProperties)) this.typeProperties[typeId] = update(list);
  }

  createOption = async (workspaceSlug: string, propertyId: string, data: TWorkItemPropertyOptionPayload) => {
    const option = await this.service.createOption(workspaceSlug, propertyId, data);
    runInAction(() => this.changeOptions(propertyId, (options) => [...options, option]));
    return option;
  };

  updateOption = async (
    workspaceSlug: string,
    propertyId: string,
    optionId: string,
    data: TWorkItemPropertyOptionPayload
  ) => {
    const option = await this.service.updateOption(workspaceSlug, propertyId, optionId, data);
    runInAction(() =>
      this.changeOptions(propertyId, (options) =>
        options.map((o) => {
          if (o.id === option.id) return option;
          // A single-value property has one default option: the API clears the others.
          const property = this.findProperty(propertyId);
          return option.is_default && property && !property.is_multi ? { ...o, is_default: false } : o;
        })
      )
    );
    return option;
  };

  deleteOption = async (workspaceSlug: string, propertyId: string, optionId: string) => {
    await this.service.deleteOption(workspaceSlug, propertyId, optionId);
    runInAction(() => {
      this.changeOptions(propertyId, (options) => options.filter((o) => o.id !== optionId));
      for (const values of Object.values(this.values))
        if (values[propertyId]) values[propertyId] = values[propertyId].filter((v) => v !== optionId);
    });
  };

  moveProperty = async (workspaceSlug: string, typeId: string, propertyId: string, direction: -1 | 1) => {
    const list = this.typeProperties[typeId] ?? [];
    const index = list.findIndex((p) => p.id === propertyId);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= list.length) return;
    // Swap with the neighbour; equal orders (new rows all default to 65535) are spread out first.
    const distinct = new Set(list.map((p) => p.sort_order)).size === list.length;
    const orders = list.map((p, i) => (distinct ? p.sort_order : (i + 1) * 1000));
    const changes: [string, number][] = [
      [list[index].id, orders[target]],
      [list[target].id, orders[index]],
    ];
    list.forEach((p, i) => {
      if (i !== index && i !== target && p.sort_order !== orders[i]) changes.push([p.id, orders[i]]);
    });
    // One at a time, so a refusal stops the rest and the list on screen stays what the API holds.
    for (const [id, sortOrder] of changes)
      // oxlint-disable-next-line no-await-in-loop
      await this.updateProperty(workspaceSlug, id, { sort_order: sortOrder });
  };

  // ------------------------------------------------------------------ values

  fetchValues = async (workspaceSlug: string, projectId: string, workItemId: string) => {
    const values = valuesFromRows(await this.service.listValues(workspaceSlug, projectId, workItemId));
    runInAction(() => {
      this.values[workItemId] = values;
    });
    return values;
  };

  setValue = async (
    workspaceSlug: string,
    projectId: string,
    workItemId: string,
    property: TWorkItemProperty,
    input: TWorkItemPropertyInput
  ) => {
    if (isEmptyInput(input)) {
      await this.service.deleteValue(workspaceSlug, projectId, workItemId, property.id);
      runInAction(() => {
        if (this.values[workItemId]) delete this.values[workItemId][property.id];
      });
      return;
    }
    const saved = await this.service.setValue(
      workspaceSlug,
      projectId,
      workItemId,
      property.id,
      toApiValue(property, input)
    );
    const rows = asList<TWorkItemPropertyValue>(saved);
    runInAction(() => {
      // Read back after assigning: MobX stores an observable copy of a new object, not the object itself.
      if (!this.values[workItemId]) this.values[workItemId] = {};
      this.values[workItemId][property.id] = valuesFromRows(rows)[property.id] ?? [];
    });
  };

  saveValues = async (
    workspaceSlug: string,
    projectId: string,
    workItemId: string,
    properties: TWorkItemProperty[],
    inputs: Record<string, TWorkItemPropertyInput>
  ) => {
    const failures: TValueSaveFailures = {};
    for (const property of properties) {
      const input = inputs[property.id];
      if (isEmptyInput(input) || !property.is_active) continue;
      try {
        // One at a time: each value is its own request, and the failures are reported per property.
        // oxlint-disable-next-line no-await-in-loop
        await this.setValue(workspaceSlug, projectId, workItemId, property, input);
      } catch (error) {
        failures[property.id] =
          error instanceof WorkItemSchemaServiceError ? error : new WorkItemSchemaServiceError(0, undefined);
      }
    }
    return failures;
  };

  // ------------------------------------------------------------------ templates

  private putTemplate(workspaceSlug: string, template: TWorkItemTemplate) {
    const replace = (list: TWorkItemTemplate[] | undefined) =>
      list?.some((t) => t.id === template.id)
        ? list.map((t) => (t.id === template.id ? template : t))
        : [template, ...(list ?? [])];
    if (this.workspaceTemplates[workspaceSlug])
      this.workspaceTemplates[workspaceSlug] = replace(this.workspaceTemplates[workspaceSlug]);
    if (template.project) this.projectTemplates[template.project] = replace(this.projectTemplates[template.project]);
  }

  fetchTemplates = async (workspaceSlug: string) => {
    const templates = await this.service.listTemplates(workspaceSlug);
    runInAction(() => {
      this.workspaceTemplates[workspaceSlug] = templates;
    });
    return templates;
  };

  fetchProjectTemplates = async (workspaceSlug: string, projectId: string) => {
    const templates = await this.service.listTemplates(workspaceSlug, projectId);
    runInAction(() => {
      this.projectTemplates[projectId] = templates;
    });
    return templates;
  };

  createTemplate = async (workspaceSlug: string, projectId: string | null, data: TWorkItemTemplatePayload) => {
    const template = await this.service.createTemplate(workspaceSlug, projectId, data);
    runInAction(() => this.putTemplate(workspaceSlug, template));
    return template;
  };

  updateTemplate = async (
    workspaceSlug: string,
    projectId: string | null,
    templateId: string,
    data: TWorkItemTemplatePayload
  ) => {
    const template = await this.service.updateTemplate(workspaceSlug, projectId, templateId, data);
    runInAction(() => this.putTemplate(workspaceSlug, template));
    return template;
  };

  deleteTemplate = async (workspaceSlug: string, projectId: string | null, templateId: string) => {
    await this.service.deleteTemplate(workspaceSlug, projectId, templateId);
    runInAction(() => {
      if (this.workspaceTemplates[workspaceSlug])
        this.workspaceTemplates[workspaceSlug] = this.workspaceTemplates[workspaceSlug].filter(
          (t) => t.id !== templateId
        );
      if (projectId && this.projectTemplates[projectId])
        this.projectTemplates[projectId] = this.projectTemplates[projectId].filter((t) => t.id !== templateId);
    });
  };

  // ------------------------------------------------------------------ relation definitions and relations

  fetchRelationDefinitions = async (workspaceSlug: string) => {
    const definitions = await this.service.listRelationDefinitions(workspaceSlug);
    runInAction(() => {
      this.relationDefinitions[workspaceSlug] = definitions;
    });
    return definitions;
  };

  createRelationDefinition = async (workspaceSlug: string, data: TWorkItemRelationDefinitionPayload) => {
    const definition = await this.service.createRelationDefinition(workspaceSlug, data);
    runInAction(() => {
      this.relationDefinitions[workspaceSlug] = [...(this.relationDefinitions[workspaceSlug] ?? []), definition];
    });
    return definition;
  };

  updateRelationDefinition = async (
    workspaceSlug: string,
    definitionId: string,
    data: TWorkItemRelationDefinitionPayload
  ) => {
    const definition = await this.service.updateRelationDefinition(workspaceSlug, definitionId, data);
    runInAction(() => {
      this.relationDefinitions[workspaceSlug] = (this.relationDefinitions[workspaceSlug] ?? []).map((d) =>
        d.id === definitionId ? definition : d
      );
    });
    return definition;
  };

  deleteRelationDefinition = async (workspaceSlug: string, definitionId: string) => {
    await this.service.deleteRelationDefinition(workspaceSlug, definitionId);
    runInAction(() => {
      this.relationDefinitions[workspaceSlug] = (this.relationDefinitions[workspaceSlug] ?? []).filter(
        (d) => d.id !== definitionId
      );
      // Its relations are gone with it.
      for (const [workItemId, byLabel] of Object.entries(this.relations)) {
        const kept: TWorkItemRelationsByLabel = {};
        for (const [label, items] of Object.entries(byLabel))
          kept[label] = items.filter((item) => item.relation_definition_id !== definitionId);
        this.relations[workItemId] = kept;
      }
    });
  };

  fetchRelations = async (workspaceSlug: string, projectId: string, workItemId: string) => {
    const relations = await this.service.listRelations(workspaceSlug, projectId, workItemId);
    runInAction(() => {
      this.relations[workItemId] = relations;
    });
    return relations;
  };

  addRelation = async (workspaceSlug: string, projectId: string, workItemId: string, data: TAddWorkItemRelation) => {
    await this.service.addRelation(workspaceSlug, projectId, workItemId, data);
    // The answer lists only the added work items; reload for the whole picture, as other relations may be replaced.
    await this.fetchRelations(workspaceSlug, projectId, workItemId);
  };

  removeRelation = async (
    workspaceSlug: string,
    projectId: string,
    workItemId: string,
    relatedWorkItemId: string,
    definitionId: string
  ) => {
    await this.service.removeRelation(workspaceSlug, projectId, workItemId, relatedWorkItemId, definitionId);
    runInAction(() => {
      const byLabel = this.relations[workItemId];
      if (!byLabel) return;
      for (const [label, items] of Object.entries(byLabel))
        byLabel[label] = items.filter(
          (item) => !(item.id === relatedWorkItemId && item.relation_definition_id === definitionId)
        );
    });
  };
}
