/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { describe, expect, it } from "vitest";
import {
  defaultInput,
  htmlToText,
  inputFromStored,
  isReadOnlyProperty,
  optionChanges,
  propertyKind,
  relationChoices,
  templatePrefill,
  textToHtml,
  toApiValue,
  validatePropertyValue,
  validatePropertyValues,
  valuesFromRows,
} from "./helpers";
import { makeDefinition, makeOption, makeProperty, makeTemplate, makeType } from "./test-utils";

const text = makeProperty("text");
const paragraph = makeProperty("para", { settings: { display_format: "multi-line" } });
const readonly = makeProperty("ro", { settings: { display_format: "readonly" }, is_required: true });
const number = makeProperty("num", { property_type: "DECIMAL" });
const date = makeProperty("date", { property_type: "DATETIME" });
const boolean = makeProperty("bool", { property_type: "BOOLEAN" });
const url = makeProperty("url", { property_type: "URL" });
const email = makeProperty("email", { property_type: "EMAIL" });
const option = makeProperty("opt", {
  property_type: "OPTION",
  options: [makeOption("o1"), makeOption("o2", { is_default: true }), makeOption("o3", { is_active: false })],
});
const tags = makeProperty("tags", { ...option, id: "tags", is_multi: true });
const member = makeProperty("member", { property_type: "RELATION", relation_type: "USER" });
const workItem = makeProperty("wi", { property_type: "RELATION", relation_type: "ISSUE" });
const formula = makeProperty("formula", { property_type: "FORMULA" });

describe("property kinds", () => {
  it("maps every API type to what the web app edits it as", () => {
    expect(
      [text, paragraph, number, date, boolean, url, email, option, member, workItem, formula].map(propertyKind)
    ).toEqual([
      "text",
      "paragraph",
      "number",
      "date",
      "boolean",
      "url",
      "email",
      "option",
      "member",
      "work_item",
      "unsupported",
    ]);
  });

  it("shows read-only text, work item relations and unsupported types without an input", () => {
    expect([readonly, workItem, formula].every(isReadOnlyProperty)).toBe(true);
    expect([text, number, option, member].some(isReadOnlyProperty)).toBe(false);
  });
});

describe("validatePropertyValue", () => {
  it("requires a value only for a required, editable property", () => {
    expect(validatePropertyValue({ ...text, is_required: true }, "  ")).toBe("required");
    expect(validatePropertyValue({ ...tags, is_required: true }, [])).toBe("required");
    expect(validatePropertyValue({ ...boolean, is_required: true }, false)).toBeNull();
    expect(validatePropertyValue(text, null)).toBeNull();
    // Set through the API, so never asked for in a form.
    expect(validatePropertyValue(readonly, null)).toBeNull();
  });

  it("checks numbers, URLs, emails and dates as the API does", () => {
    expect(validatePropertyValue(number, "12.5")).toBeNull();
    expect(validatePropertyValue(number, -3)).toBeNull();
    expect(validatePropertyValue(number, "twelve")).toBe("number");
    expect(validatePropertyValue(number, true)).toBe("number");
    expect(validatePropertyValue(url, "https://example.com/a?b=1")).toBeNull();
    expect(validatePropertyValue(url, "http://localhost:3000")).toBeNull();
    expect(validatePropertyValue(url, "example.com")).toBe("url");
    expect(validatePropertyValue(url, "javascript:alert(1)")).toBe("url");
    expect(validatePropertyValue(email, "ops@example.com")).toBeNull();
    expect(validatePropertyValue(email, "ops@example")).toBe("email");
    expect(validatePropertyValue(date, "2026-12-09")).toBeNull();
    expect(validatePropertyValue(date, "2026-02-30")).toBe("date");
    expect(validatePropertyValue(date, "09/12/2026")).toBe("date");
  });

  it("takes only the property's own options, one unless it is multi-value", () => {
    expect(validatePropertyValue(option, "o1")).toBeNull();
    expect(validatePropertyValue(option, "elsewhere")).toBe("option");
    expect(validatePropertyValue(option, ["o1"])).toBe("single");
    expect(validatePropertyValue(tags, ["o1", "o2"])).toBeNull();
    expect(validatePropertyValue(tags, ["o1", "nope"])).toBe("option");
  });

  it("collects every active property's error", () => {
    const errors = validatePropertyValues([{ ...text, is_required: true }, url, { ...number, is_active: false }], {
      url: "nope",
      num: "x",
    });
    expect(errors).toEqual({ text: "required", url: "url" });
  });
});

describe("values", () => {
  it("turns stored rows into lists by property and back into inputs", () => {
    const stored = valuesFromRows([
      {
        id: "1",
        property_id: "tags",
        issue_id: "w",
        value: "o1",
        value_type: "OPTION",
        value_detail: null,
        created_at: null,
        updated_at: null,
      },
      {
        id: "2",
        property_id: "tags",
        issue_id: "w",
        value: "o2",
        value_type: "OPTION",
        value_detail: null,
        created_at: null,
        updated_at: null,
      },
      {
        id: "3",
        property_id: "num",
        issue_id: "w",
        value: 3,
        value_type: "DECIMAL",
        value_detail: null,
        created_at: null,
        updated_at: null,
      },
      {
        id: "4",
        property_id: "gone",
        issue_id: "w",
        value: null,
        value_type: "TEXT",
        value_detail: null,
        created_at: null,
        updated_at: null,
      },
    ]);
    expect(stored).toEqual({ tags: ["o1", "o2"], num: [3] });
    expect(inputFromStored(tags, stored.tags)).toEqual(["o1", "o2"]);
    expect(inputFromStored(number, stored.num)).toBe(3);
    expect(inputFromStored(text, undefined)).toBeNull();
    expect(inputFromStored(tags, undefined)).toEqual([]);
  });

  it("sends numbers as numbers, booleans as booleans and trimmed text", () => {
    expect(toApiValue(number, "2.50")).toBe(2.5);
    expect(toApiValue(boolean, "true")).toBe(true);
    expect(toApiValue(text, "  hi  ")).toBe("hi");
    expect(toApiValue(paragraph, "  keep\n")).toBe("  keep\n");
    expect(toApiValue(tags, ["o1", "o2"])).toEqual(["o1", "o2"]);
  });

  it("starts from the property's default", () => {
    expect(defaultInput(option)).toBe("o2");
    expect(defaultInput({ ...tags, default_value: ["o1", "o3"] })).toEqual(["o1", "o3"]);
    expect(defaultInput({ ...boolean, default_value: ["true"] })).toBe(true);
    expect(defaultInput({ ...number, default_value: ["4"] })).toBe(4);
    expect(defaultInput({ ...number, default_value: ["x"] })).toBeNull();
    expect(defaultInput(text)).toBeNull();
    expect(defaultInput({ ...tags, options: [] })).toEqual([]);
  });
});

describe("templatePrefill", () => {
  const context = {
    projectTypes: [makeType("bug"), makeType("old", { is_active: false })],
    labelIds: ["l1", "l2"],
    memberIds: ["u1"],
    stateIds: ["s1"],
  };

  it("fills the form, the type and its property values from the template", () => {
    const template = makeTemplate("t", {
      template_data: {
        name: "Crash in {area}",
        description_html: "<p>Steps</p>",
        priority: "high",
        state_id: "s1",
        label_ids: ["l1", "gone"],
        assignee_ids: ["u1", "left"],
        type_id: "bug",
        properties: { severity: "o1", tags: ["a", "b"] },
      },
    });

    const prefill = templatePrefill(template, context);

    expect(prefill.form).toEqual({
      name: "Crash in {area}",
      description_html: "<p>Steps</p>",
      priority: "high",
      state_id: "s1",
      label_ids: ["l1"],
      assignee_ids: ["u1"],
      type_id: "bug",
    });
    expect(prefill.typeId).toBe("bug");
    expect(prefill.properties).toEqual({ severity: "o1", tags: ["a", "b"] });
  });

  it("reads the keys MCP writes and drops what the project does not have", () => {
    const template = makeTemplate("t", {
      description_html: "<p>From the template</p>",
      template_data: {
        labels: ["l2"],
        assignees: ["u1"],
        state: "elsewhere",
        priority: "critical",
        type: "old",
        properties: { severity: "o1" },
      } as never,
    });

    const prefill = templatePrefill(template, context);

    expect(prefill.form).toEqual({
      description_html: "<p>From the template</p>",
      label_ids: ["l2"],
      assignee_ids: ["u1"],
    });
    // An inactive (or missing) type is not applied, nor its values.
    expect(prefill.typeId).toBeNull();
    expect(prefill.properties).toEqual({});
  });

  it("applies an empty template as nothing", () => {
    expect(templatePrefill(makeTemplate("t"), context)).toEqual({ form: {}, typeId: null, properties: {} });
  });
});

describe("template descriptions", () => {
  it("round-trips plain text through the editor's HTML", () => {
    const html = textToHtml("Steps to reproduce\n1. Open <app> & click");
    expect(html).toBe("<p>Steps to reproduce</p><p>1. Open &lt;app&gt; &amp; click</p>");
    expect(htmlToText(html)).toBe("Steps to reproduce\n1. Open <app> & click");
    expect(textToHtml("   ")).toBe("");
    expect(htmlToText("<p>a<br/>b</p><ul><li>c</li></ul>")).toBe("a\nb\nc");
  });
});

describe("relation choices", () => {
  it("offers each definition's outward and inward labels, once when they are the same", () => {
    const choices = relationChoices([
      makeDefinition("d1", { outward: "implements", inward: "implemented by" }),
      makeDefinition("d2", { outward: "pairs with", inward: "pairs with" }),
    ]);
    expect(choices.map((c) => [c.definition.id, c.label])).toEqual([
      ["d1", "implements"],
      ["d1", "implemented by"],
      ["d2", "pairs with"],
    ]);
  });
});

describe("optionChanges", () => {
  it("creates new options, updates changed ones and deletes removed ones", () => {
    const current = [makeOption("o1", { name: "Low" }), makeOption("o2", { name: "High" }), makeOption("o3")];
    const changes = optionChanges(current, [
      { key: "o1", id: "o1", name: "Low", is_default: false },
      { key: "o2", id: "o2", name: "Highest ", is_default: true },
      { key: "new-1", name: " Medium", is_default: false },
    ]);
    expect(changes.create).toEqual([{ name: "Medium", is_default: false, i: 0 }]);
    expect(changes.update).toEqual([{ id: "o2", name: "Highest", is_default: true }]);
    expect(changes.remove).toEqual(["o3"]);
  });
});
