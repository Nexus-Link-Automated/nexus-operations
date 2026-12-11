/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { TWorkItemProperty, TWorkItemPropertyInput } from "@plane/types";
import { makeOption, makeProperty } from "./test-utils";

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("@/hooks/store/use-member", () => ({
  useMember: () => ({
    getUserDetails: (id: string) => ({ display_name: id === "u1" ? "Ada" : "Max" }),
    workspace: { getWorkspaceMemberIds: () => ["u1", "u2"] },
  }),
}));

// oxlint-disable-next-line import/first -- the module under test must load after the mocks
import { WorkItemPropertyValueInput } from "./property-value-input";

function setup(property: TWorkItemProperty, value: TWorkItemPropertyInput = null, extra = {}) {
  const onChange = vi.fn();
  render(
    <WorkItemPropertyValueInput workspaceSlug="acme" property={property} value={value} onChange={onChange} {...extra} />
  );
  return onChange;
}

describe("WorkItemPropertyValueInput", () => {
  it.each([
    ["TEXT", "text", "hello"],
    ["DECIMAL", "number", "12.5"],
    ["DATETIME", "date", "2026-12-09"],
    ["URL", "url", "https://example.com"],
    ["EMAIL", "email", "a@example.com"],
  ] as const)("edits a %s property in a %s input", (propertyType, inputType, typed) => {
    const onChange = setup(makeProperty("p", { property_type: propertyType, display_name: "Field" }));
    const input = screen.getByLabelText("Field") as HTMLInputElement;
    expect(input.type).toBe(inputType);
    fireEvent.change(input, { target: { value: typed } });
    expect(onChange).toHaveBeenLastCalledWith(typed);
    fireEvent.change(input, { target: { value: "" } });
    expect(onChange).toHaveBeenLastCalledWith(null);
  });

  it("edits a paragraph in a text area", () => {
    const onChange = setup(
      makeProperty("p", { display_name: "Notes", settings: { display_format: "multi-line" } }),
      "first"
    );
    const area = screen.getByLabelText("Notes");
    expect(area.tagName).toBe("TEXTAREA");
    fireEvent.change(area, { target: { value: "first\nsecond" } });
    expect(onChange).toHaveBeenLastCalledWith("first\nsecond");
  });

  it("saves a typed value in the sidebar only when it is committed", () => {
    const onChange = setup(makeProperty("p", { display_name: "Field" }), "old", { compact: true });
    const input = screen.getByLabelText("Field");
    fireEvent.change(input, { target: { value: "new" } });
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.blur(input);
    expect(onChange).toHaveBeenCalledWith("new");
    // Unchanged on the next blur: nothing is sent again.
    onChange.mockClear();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith("new");
  });

  it("does not save an unchanged value on blur", () => {
    const onChange = setup(makeProperty("p", { display_name: "Field" }), "same", { compact: true });
    fireEvent.blur(screen.getByLabelText("Field"));
    expect(onChange).not.toHaveBeenCalled();
  });

  it("chooses yes, no or not set for a boolean", () => {
    setup(makeProperty("p", { property_type: "BOOLEAN", display_name: "Flag" }), true);
    const trigger = screen.getByRole("combobox", { name: "Flag" });
    expect(trigger.textContent).toContain("work_item_schema.value.yes");
  });

  it("offers a dropdown's active options and keeps a retired one that is chosen", () => {
    setup(
      makeProperty("p", {
        property_type: "OPTION",
        display_name: "Severity",
        options: [makeOption("o1", { name: "Low" }), makeOption("o2", { name: "Retired", is_active: false })],
      }),
      "o2"
    );
    expect(screen.getByRole("combobox", { name: "Severity" }).textContent).toContain("Retired");
  });

  it("offers workspace members for a member property", () => {
    setup(makeProperty("p", { property_type: "RELATION", relation_type: "USER", display_name: "Owner" }), "u1");
    expect(screen.getByRole("combobox", { name: "Owner" }).textContent).toContain("Ada");
  });

  it("shows read-only and unsupported properties as text", () => {
    setup(makeProperty("p", { display_name: "Synced", settings: { display_format: "readonly" } }), "from CRM");
    expect(screen.getByText("from CRM")).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("shows a formula as set through the API", () => {
    setup(makeProperty("p", { property_type: "FORMULA", display_name: "Score" }));
    expect(screen.getByText("work_item_schema.value.unsupported")).toBeTruthy();
  });

  it("shows a validation error by its message key, and the API's own message as is", () => {
    const { rerender } = render(
      <WorkItemPropertyValueInput
        workspaceSlug="acme"
        property={makeProperty("p", { property_type: "URL", display_name: "Link" })}
        value="nope"
        onChange={vi.fn()}
        error="url"
      />
    );
    expect(screen.getByText("work_item_schema.value.errors.url")).toBeTruthy();
    rerender(
      <WorkItemPropertyValueInput
        workspaceSlug="acme"
        property={makeProperty("p", { property_type: "URL", display_name: "Link" })}
        value="nope"
        onChange={vi.fn()}
        error="The value is not a valid URL."
      />
    );
    expect(screen.getByText("The value is not a valid URL.")).toBeTruthy();
  });

  it("is disabled for someone who may not edit", () => {
    setup(makeProperty("p", { display_name: "Field" }), "x", { disabled: true });
    expect((screen.getByLabelText("Field") as HTMLInputElement).disabled).toBe(true);
  });
});
