/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { describe, expect, it, vi } from "vitest";
import { WorkItemSchemaServiceError } from "@plane/services";
import {
  fakeSchemaService,
  makeOption,
  makeProperty,
  makeTemplate,
  makeType,
} from "@/components/work-item-schema/test-utils";
import { WorkItemSchemaStore } from "./work-item-schema.store";

describe("WorkItemSchemaStore", () => {
  it("loads a project's types and features and says whether types are in use", async () => {
    const service = fakeSchemaService({
      listProjectTypes: vi.fn().mockResolvedValue([makeType("t1", { project_ids: ["p1"] })]),
      getProjectFeatures: vi.fn().mockResolvedValue({ work_item_types: true }),
    });
    const store = new WorkItemSchemaStore({ service });
    expect(store.isTypesEnabled("p1")).toBe(false);

    await store.fetchProjectTypes("acme", "p1");
    expect(store.isTypesEnabled("p1")).toBe(false);
    await store.fetchProjectFeatures("acme", "p1");

    expect(store.isTypesEnabled("p1")).toBe(true);
    expect(store.getProjectTypes("p1")?.map((t) => t.id)).toEqual(["t1"]);
    // Switched on but every type inactive: not in use.
    store.projectTypes.p1 = [makeType("t1", { is_active: false })];
    expect(store.isTypesEnabled("p1")).toBe(false);
  });

  it("creates a type straight into the project and keeps the catalogue in step", async () => {
    const created = makeType("t2", { name: "Story", project_ids: ["p1"] });
    const service = fakeSchemaService({
      listWorkspaceTypes: vi.fn().mockResolvedValue([makeType("t1")]),
      listProjectTypes: vi.fn().mockResolvedValue([]),
      getProjectFeatures: vi.fn().mockResolvedValue({ work_item_types: false }),
      createType: vi.fn().mockResolvedValue(created),
    });
    const store = new WorkItemSchemaStore({ service });
    await store.fetchWorkspaceTypes("acme");
    await store.fetchProjectTypes("acme", "p1");
    await store.fetchProjectFeatures("acme", "p1");

    await store.createType("acme", { name: "Story" }, "p1");

    expect(service.createType).toHaveBeenCalledWith("acme", { name: "Story", project_ids: ["p1"] });
    expect(store.workspaceTypes.acme.map((t) => t.id)).toEqual(["t1", "t2"]);
    expect(store.projectTypes.p1.map((t) => t.id)).toEqual(["t2"]);
    expect(store.projectFeatures.p1.work_item_types).toBe(true);
  });

  it("imports, removes and deletes types", async () => {
    const service = fakeSchemaService({
      listWorkspaceTypes: vi.fn().mockResolvedValue([makeType("t1"), makeType("t2")]),
      listProjectTypes: vi.fn().mockResolvedValue([]),
      importTypes: vi.fn().mockResolvedValue([makeType("t1", { project_ids: ["p1"] })]),
    });
    const store = new WorkItemSchemaStore({ service });
    await store.fetchWorkspaceTypes("acme");
    await store.fetchProjectTypes("acme", "p1");

    await store.importTypes("acme", "p1", ["t1"]);
    expect(store.projectTypes.p1.map((t) => t.id)).toEqual(["t1"]);
    expect(store.workspaceTypes.acme[0].project_ids).toEqual(["p1"]);

    await store.removeTypeFromProject("acme", "p1", "t1");
    expect(service.removeTypeFromProject).toHaveBeenCalledWith("acme", "p1", "t1");
    expect(store.projectTypes.p1).toEqual([]);
    expect(store.workspaceTypes.acme[0].project_ids).toEqual([]);

    await store.deleteType("acme", "t2");
    expect(store.workspaceTypes.acme.map((t) => t.id)).toEqual(["t1"]);
  });

  it("keeps the store unchanged when the API refuses", async () => {
    const service = fakeSchemaService({
      listWorkspaceTypes: vi.fn().mockResolvedValue([makeType("t1")]),
      deleteType: vi
        .fn()
        .mockRejectedValue(new WorkItemSchemaServiceError(400, { error: "In use", code: "type_in_use" })),
    });
    const store = new WorkItemSchemaStore({ service });
    await store.fetchWorkspaceTypes("acme");

    await expect(store.deleteType("acme", "t1")).rejects.toMatchObject({ code: "type_in_use" });
    expect(store.workspaceTypes.acme.map((t) => t.id)).toEqual(["t1"]);
  });

  it("creates a property attached to the type, after the type's last one", async () => {
    const service = fakeSchemaService({
      listTypeProperties: vi.fn().mockResolvedValue([makeProperty("a", { sort_order: 2000, issue_type_ids: ["t1"] })]),
      createProperty: vi.fn().mockResolvedValue(makeProperty("b", { sort_order: 3000, issue_type_ids: [] })),
    });
    const store = new WorkItemSchemaStore({ service });
    await store.fetchTypeProperties("acme", "p1", "t1");

    const created = await store.createProperty("acme", "t1", { display_name: "B", property_type: "TEXT" });

    expect(service.createProperty).toHaveBeenCalledWith("acme", {
      display_name: "B",
      property_type: "TEXT",
      sort_order: 3000,
    });
    expect(service.attachProperties).toHaveBeenCalledWith("acme", "t1", ["b"]);
    expect(created.issue_type_ids).toEqual(["t1"]);
    expect(store.getTypeProperties("t1")?.map((p) => p.id)).toEqual(["a", "b"]);
  });

  it("detaches, updates and deletes properties wherever they are loaded", async () => {
    const property = makeProperty("a", { issue_type_ids: ["t1"] });
    const service = fakeSchemaService({
      listTypeProperties: vi.fn().mockResolvedValue([property]),
      listWorkspaceProperties: vi.fn().mockResolvedValue([property]),
      updateProperty: vi.fn().mockResolvedValue({ ...property, display_name: "Renamed" }),
      listValues: vi.fn().mockResolvedValue([{ id: "v", property_id: "a", value: "x" }]),
    });
    const store = new WorkItemSchemaStore({ service });
    await store.fetchTypeProperties("acme", "p1", "t1");
    await store.fetchWorkspaceProperties("acme");
    await store.fetchValues("acme", "p1", "w1");

    await store.updateProperty("acme", "a", { display_name: "Renamed" });
    expect(store.typeProperties.t1[0].display_name).toBe("Renamed");
    expect(store.workspaceProperties.acme[0].display_name).toBe("Renamed");

    await store.detachProperty("acme", "t1", "a");
    expect(store.typeProperties.t1).toEqual([]);
    expect(store.workspaceProperties.acme[0].issue_type_ids).toEqual([]);

    await store.deleteProperty("acme", "a");
    expect(store.workspaceProperties.acme).toEqual([]);
    expect(store.getValues("w1")).toEqual({});
  });

  it("orders properties by moving one past its neighbour, spreading equal orders first", async () => {
    const service = fakeSchemaService({
      listTypeProperties: vi
        .fn()
        .mockResolvedValue(
          ["a", "b", "c"].map((id) => makeProperty(id, { sort_order: 65535, issue_type_ids: ["t1"] }))
        ),
      updateProperty: vi.fn((_slug: string, id: string, data: { sort_order?: number }) =>
        Promise.resolve(makeProperty(id, { sort_order: data.sort_order, issue_type_ids: ["t1"] }))
      ),
    });
    const store = new WorkItemSchemaStore({ service });
    await store.fetchTypeProperties("acme", "p1", "t1");

    await store.moveProperty("acme", "t1", "c", -1);

    expect(store.getTypeProperties("t1")?.map((p) => p.id)).toEqual(["a", "c", "b"]);
    // Out of range: nothing is sent.
    service.updateProperty.mockClear();
    await store.moveProperty("acme", "t1", "a", -1);
    expect(service.updateProperty).not.toHaveBeenCalled();
  });

  it("adds, changes and removes options, clearing other defaults on a single-value property", async () => {
    const property = makeProperty("a", {
      property_type: "OPTION",
      issue_type_ids: ["t1"],
      options: [makeOption("o1", { is_default: true, sort_order: 1 })],
    });
    const service = fakeSchemaService({
      listTypeProperties: vi.fn().mockResolvedValue([property]),
      createOption: vi.fn().mockResolvedValue(makeOption("o2", { sort_order: 2 })),
      updateOption: vi.fn().mockResolvedValue(makeOption("o2", { sort_order: 2, is_default: true })),
    });
    const store = new WorkItemSchemaStore({ service });
    await store.fetchTypeProperties("acme", "p1", "t1");

    await store.createOption("acme", "a", { name: "o2" });
    expect(store.typeProperties.t1[0].options?.map((o) => o.id)).toEqual(["o1", "o2"]);
    await store.updateOption("acme", "a", "o2", { is_default: true });
    expect(store.typeProperties.t1[0].options?.map((o) => o.is_default)).toEqual([false, true]);
    await store.deleteOption("acme", "a", "o1");
    expect(store.typeProperties.t1[0].options?.map((o) => o.id)).toEqual(["o2"]);
  });

  it("reads, sets and clears a work item's values", async () => {
    const text = makeProperty("text");
    const tags = makeProperty("tags", { property_type: "OPTION", is_multi: true });
    const amount = makeProperty("amount", { property_type: "DECIMAL" });
    const service = fakeSchemaService({
      listValues: vi.fn().mockResolvedValue([
        { id: "1", property_id: "tags", value: "o1" },
        { id: "2", property_id: "tags", value: "o2" },
      ]),
      setValue: vi
        .fn()
        .mockResolvedValueOnce({ id: "3", property_id: "text", value: "hello" })
        .mockResolvedValueOnce([{ id: "4", property_id: "tags", value: "o3" }])
        .mockResolvedValueOnce({ id: "5", property_id: "amount", value: 2.5 }),
    });
    const store = new WorkItemSchemaStore({ service });

    expect(await store.fetchValues("acme", "p1", "w1")).toEqual({ tags: ["o1", "o2"] });
    await store.setValue("acme", "p1", "w1", text, "  hello ");
    expect(service.setValue).toHaveBeenLastCalledWith("acme", "p1", "w1", "text", "hello");
    await store.setValue("acme", "p1", "w1", tags, ["o3"]);
    await store.setValue("acme", "p1", "w1", amount, "2.5");
    expect(service.setValue).toHaveBeenLastCalledWith("acme", "p1", "w1", "amount", 2.5);
    expect(store.getValues("w1")).toEqual({ tags: ["o3"], text: ["hello"], amount: [2.5] });

    await store.setValue("acme", "p1", "w1", tags, []);
    expect(service.deleteValue).toHaveBeenCalledWith("acme", "p1", "w1", "tags");
    expect(store.getValues("w1")).toEqual({ text: ["hello"], amount: [2.5] });
  });

  it("saves a new work item's values one by one and reports the refused ones", async () => {
    const a = makeProperty("a");
    const b = makeProperty("b", { property_type: "URL" });
    const c = makeProperty("c");
    const service = fakeSchemaService({
      setValue: vi
        .fn()
        .mockResolvedValueOnce({ id: "1", property_id: "a", value: "x" })
        .mockRejectedValueOnce(new WorkItemSchemaServiceError(400, { error: "The value is not a valid URL." })),
    });
    const store = new WorkItemSchemaStore({ service });

    const failures = await store.saveValues("acme", "p1", "w1", [a, b, c], { a: "x", b: "nope", c: "" });

    expect(service.setValue).toHaveBeenCalledTimes(2);
    expect(Object.keys(failures)).toEqual(["b"]);
    expect(failures.b.message).toBe("The value is not a valid URL.");
    expect(store.getValues("w1")).toEqual({ a: ["x"] });
  });

  it("lists the templates a project's create dialog offers and keeps them in step", async () => {
    const service = fakeSchemaService({
      listTemplates: vi
        .fn()
        .mockResolvedValue([
          makeTemplate("ws", { project: null }),
          makeTemplate("mine", { project: "p1" }),
          makeTemplate("other", { project: "p2" }),
        ]),
      createTemplate: vi.fn().mockResolvedValue(makeTemplate("new", { project: "p1" })),
      updateTemplate: vi.fn().mockResolvedValue(makeTemplate("mine", { project: "p1", name: "Renamed" })),
    });
    const store = new WorkItemSchemaStore({ service });
    await store.fetchTemplates("acme");

    expect(store.getTemplatesForProject("acme", "p1").map((t) => t.id)).toEqual(["ws", "mine"]);
    await store.createTemplate("acme", "p1", { name: "New" });
    expect(store.getTemplatesForProject("acme", "p1").map((t) => t.id)).toEqual(["new", "ws", "mine"]);
    expect(store.projectTemplates.p1.map((t) => t.id)).toEqual(["new"]);
    await store.updateTemplate("acme", "p1", "mine", { name: "Renamed" });
    expect(store.workspaceTemplates.acme.find((t) => t.id === "mine")?.name).toBe("Renamed");
    await store.deleteTemplate("acme", "p1", "new");
    expect(store.getTemplatesForProject("acme", "p1").map((t) => t.id)).toEqual(["ws", "mine"]);
    // The updated project template joined the project's list; the deleted one left it.
    expect(store.projectTemplates.p1.map((t) => t.id)).toEqual(["mine"]);
  });

  it("manages relation definitions and a work item's custom relations", async () => {
    const builtIn = { id: "b", name: "Relates to", outward: "relates_to", inward: "relates_to", is_built_in: true };
    const implementsDef = { id: "d1", name: "Implements", outward: "implements", inward: "implemented by" };
    const service = fakeSchemaService({
      listRelationDefinitions: vi.fn().mockResolvedValue([
        { ...builtIn, is_active: true },
        { ...implementsDef, is_active: true },
        { id: "d2", name: "Old", outward: "old", inward: "old", is_active: false },
      ]),
      listRelations: vi.fn().mockResolvedValue({
        implements: [{ id: "w2", relation_type: "implements", relation_definition_id: "d1" }],
        relates_to: [],
      }),
    });
    const store = new WorkItemSchemaStore({ service });
    await store.fetchRelationDefinitions("acme");
    expect(store.getCustomRelationDefinitions("acme").map((d) => d.id)).toEqual(["d1"]);

    await store.addRelation("acme", "p1", "w1", { definitionId: "d1", label: "implements", workItemIds: ["w2"] });
    expect(service.addRelation).toHaveBeenCalledWith("acme", "p1", "w1", {
      definitionId: "d1",
      label: "implements",
      workItemIds: ["w2"],
    });
    expect(store.relations.w1.implements.map((r) => r.id)).toEqual(["w2"]);

    await store.removeRelation("acme", "p1", "w1", "w2", "d1");
    expect(service.removeRelation).toHaveBeenCalledWith("acme", "p1", "w1", "w2", "d1");
    expect(store.relations.w1.implements).toEqual([]);

    await store.fetchRelations("acme", "p1", "w1");
    await store.deleteRelationDefinition("acme", "d1");
    expect(store.relations.w1.implements).toEqual([]);
    expect(store.relationDefinitions.acme.map((d) => d.id)).toEqual(["b", "d2"]);
  });
});
