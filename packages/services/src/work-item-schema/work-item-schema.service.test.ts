/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { describe, expect, it, vi } from "vitest";
import { WorkItemSchemaService, WorkItemSchemaServiceError } from "./work-item-schema.service";

type TSpied = {
  get: () => Promise<unknown>;
  post: () => Promise<unknown>;
  patch: () => Promise<unknown>;
  delete: () => Promise<unknown>;
};

function service() {
  const schema = new WorkItemSchemaService("http://api");
  const spied = schema as unknown as TSpied;
  const get = vi.spyOn(spied, "get").mockResolvedValue({ data: [] });
  const post = vi.spyOn(spied, "post").mockResolvedValue({ data: {} });
  const patch = vi.spyOn(spied, "patch").mockResolvedValue({ data: {} });
  const del = vi.spyOn(spied, "delete").mockResolvedValue({ data: undefined });
  return { schema, get, post, patch, del };
}

const WS = "/api/workspaces/acme";
const P = `${WS}/projects/p1`;

describe("WorkItemSchemaService", () => {
  it("uses the session routes for types and project features", async () => {
    const { schema, get, post, patch, del } = service();
    get.mockResolvedValueOnce({ data: [{ id: "t1" }] });

    expect(await schema.listWorkspaceTypes("acme")).toEqual([{ id: "t1" }]);
    expect(get).toHaveBeenLastCalledWith(`${WS}/work-item-types/`);
    await schema.listProjectTypes("acme", "p1");
    expect(get).toHaveBeenLastCalledWith(`${P}/work-item-types/`);
    await schema.createType("acme", { name: "Bug", project_ids: ["p1"] });
    expect(post).toHaveBeenLastCalledWith(`${WS}/work-item-types/`, { name: "Bug", project_ids: ["p1"] });
    await schema.updateType("acme", "t1", { is_active: false });
    expect(patch).toHaveBeenLastCalledWith(`${WS}/work-item-types/t1/`, { is_active: false });
    await schema.deleteType("acme", "t1");
    expect(del).toHaveBeenLastCalledWith(`${WS}/work-item-types/t1/`);
    await schema.importTypes("acme", "p1", ["t1", "t2"]);
    expect(post).toHaveBeenLastCalledWith(`${P}/import-work-item-types/`, { work_item_types: ["t1", "t2"] });
    await schema.removeTypeFromProject("acme", "p1", "t1");
    expect(del).toHaveBeenLastCalledWith(`${P}/work-item-types/t1/`);
    await schema.getProjectFeatures("acme", "p1");
    expect(get).toHaveBeenLastCalledWith(`${P}/features/`);
    await schema.updateProjectFeatures("acme", "p1", { work_item_types: true });
    expect(patch).toHaveBeenLastCalledWith(`${P}/features/`, { work_item_types: true });
  });

  it("manages properties, their options and their links to types", async () => {
    const { schema, get, post, patch, del } = service();

    await schema.listWorkspaceProperties("acme");
    expect(get).toHaveBeenLastCalledWith(`${WS}/work-item-properties/`);
    await schema.listTypeProperties("acme", "p1", "t1");
    expect(get).toHaveBeenLastCalledWith(`${P}/work-item-types/t1/work-item-properties/`);
    const body = { display_name: "Severity", property_type: "OPTION" as const, options: [{ name: "Low" }] };
    await schema.createProperty("acme", body);
    expect(post).toHaveBeenLastCalledWith(`${WS}/work-item-properties/`, body);
    await schema.updateProperty("acme", "pr1", { is_required: true });
    expect(patch).toHaveBeenLastCalledWith(`${WS}/work-item-properties/pr1/`, { is_required: true });
    await schema.deleteProperty("acme", "pr1");
    expect(del).toHaveBeenLastCalledWith(`${WS}/work-item-properties/pr1/`);
    await schema.attachProperties("acme", "t1", ["pr1"]);
    expect(post).toHaveBeenLastCalledWith(`${WS}/work-item-types/t1/properties/`, { properties: ["pr1"] });
    await schema.detachProperty("acme", "t1", "pr1");
    expect(del).toHaveBeenLastCalledWith(`${WS}/work-item-types/t1/properties/pr1/`);
    await schema.createOption("acme", "pr1", { name: "High" });
    expect(post).toHaveBeenLastCalledWith(`${WS}/work-item-properties/pr1/options/`, { name: "High" });
    await schema.updateOption("acme", "pr1", "o1", { sort_order: 2 });
    expect(patch).toHaveBeenLastCalledWith(`${WS}/work-item-properties/pr1/options/o1/`, { sort_order: 2 });
    await schema.deleteOption("acme", "pr1", "o1");
    expect(del).toHaveBeenLastCalledWith(`${WS}/work-item-properties/pr1/options/o1/`);
  });

  it("reads and writes a work item's values", async () => {
    const { schema, get, post, del } = service();
    get.mockResolvedValueOnce({ data: [{ id: "v1", property_id: "pr1", value: "x" }] });

    expect(await schema.listValues("acme", "p1", "w1")).toEqual([{ id: "v1", property_id: "pr1", value: "x" }]);
    expect(get).toHaveBeenLastCalledWith(`${P}/work-items/w1/work-item-property-values/`);
    await schema.setValue("acme", "p1", "w1", "pr1", ["o1", "o2"]);
    expect(post).toHaveBeenLastCalledWith(`${P}/work-items/w1/work-item-properties/pr1/values/`, {
      value: ["o1", "o2"],
    });
    await schema.setValue("acme", "p1", "w1", "pr2", false);
    expect(post).toHaveBeenLastCalledWith(`${P}/work-items/w1/work-item-properties/pr2/values/`, { value: false });
    await schema.deleteValue("acme", "p1", "w1", "pr1");
    expect(del).toHaveBeenLastCalledWith(`${P}/work-items/w1/work-item-properties/pr1/values/`);
  });

  it("scopes templates to the workspace or a project", async () => {
    const { schema, get, post, patch, del } = service();

    await schema.listTemplates("acme");
    expect(get).toHaveBeenLastCalledWith(`${WS}/workitems/templates/`);
    await schema.listTemplates("acme", "p1");
    expect(get).toHaveBeenLastCalledWith(`${P}/workitems/templates/`);
    await schema.createTemplate("acme", "p1", { name: "Bug", template_data: { priority: "high" } });
    expect(post).toHaveBeenLastCalledWith(`${P}/workitems/templates/`, {
      name: "Bug",
      template_data: { priority: "high" },
    });
    await schema.createTemplate("acme", null, { name: "Any" });
    expect(post).toHaveBeenLastCalledWith(`${WS}/workitems/templates/`, { name: "Any" });
    await schema.updateTemplate("acme", "p1", "tp1", { name: "Renamed" });
    expect(patch).toHaveBeenLastCalledWith(`${P}/workitems/templates/tp1/`, { name: "Renamed" });
    await schema.deleteTemplate("acme", null, "tp2");
    expect(del).toHaveBeenLastCalledWith(`${WS}/workitems/templates/tp2/`);
  });

  it("lists relation definitions from the page and names the definition when removing a relation", async () => {
    const { schema, get, post, del } = service();
    get.mockResolvedValueOnce({ data: { results: [{ id: "d1" }], total_count: 1 } });

    expect(await schema.listRelationDefinitions("acme")).toEqual([{ id: "d1" }]);
    expect(get).toHaveBeenLastCalledWith(`${WS}/work-item-relation-definitions/`, { params: { per_page: 100 } });
    await schema.addRelation("acme", "p1", "w1", { definitionId: "d1", label: "implements", workItemIds: ["w2"] });
    expect(post).toHaveBeenLastCalledWith(`${P}/work-items/w1/work-item-relations/`, {
      relation_definition_id: "d1",
      relation_definition_type: "implements",
      work_item_ids: ["w2"],
    });
    await schema.removeRelation("acme", "p1", "w1", "w2", "d1");
    expect(del).toHaveBeenLastCalledWith(`${P}/work-items/w1/work-item-relations/w2/`, undefined, {
      params: { relation_definition_id: "d1" },
    });
  });

  it("throws the API's refusal with its code", async () => {
    const { schema, del } = service();
    del.mockRejectedValueOnce({
      response: { status: 400, data: { error: "2 work item(s) use the type.", code: "type_in_use" } },
    });

    const error = await schema.deleteType("acme", "t1").catch((e: unknown) => e);

    expect(error).toBeInstanceOf(WorkItemSchemaServiceError);
    expect(error).toMatchObject({ status: 400, code: "type_in_use", message: "2 work item(s) use the type." });
  });

  it("reports a network failure without a body", async () => {
    const { schema, get } = service();
    get.mockRejectedValueOnce(new Error("offline"));

    const error = await schema.listWorkspaceTypes("acme").catch((e: unknown) => e);

    expect(error).toMatchObject({ status: 0, code: null, message: "Request failed (network error)" });
  });
});
