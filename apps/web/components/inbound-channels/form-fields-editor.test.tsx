/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useState } from "react";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { TFormField } from "@plane/types";
import { newField } from "./helpers";

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

// oxlint-disable-next-line import/first -- the module under test must load after the mocks
import { FormFieldsEditor } from "./form-fields-editor";

const PROPERTY = "property:3f1c9a52-8a0e-4c11-9a3e-2f1b7c5d9e10";

/** The editor with its own state, as the dialog holds it; `seen` gets every list it reports. */
function Harness({ initial, seen }: { initial: TFormField[]; seen: TFormField[][] }) {
  const [fields, setFields] = useState(initial);
  return (
    <FormFieldsEditor
      fields={fields}
      onChange={(next) => {
        seen.push(next);
        setFields(next);
      }}
    />
  );
}

const rows = () => screen.getAllByTestId("form-field-row");
const last = <T,>(items: T[]) => items[items.length - 1];

describe("FormFieldsEditor", () => {
  it("lets a select's options be typed with commas", async () => {
    const seen: TFormField[][] = [];
    render(<Harness initial={[{ ...newField(0, "select"), id: "kind", label: "Kind" }]} seen={seen} />);
    const input = within(rows()[0]).getByLabelText("intake_channels.form.options") as HTMLInputElement;
    // Key by key, as a person types: the comma must survive until the next option is typed.
    await userEvent.setup().type(input, "Bug, Idea");
    expect(input.value).toBe("Bug, Idea");
    expect(last(seen)[0].options).toEqual(["Bug", "Idea"]);
  });

  it("keeps a custom property mapping when the field's type changes", async () => {
    const seen: TFormField[][] = [];
    render(
      <Harness initial={[{ ...newField(0, "text"), id: "plan", label: "Plan", maps_to: PROPERTY }]} seen={seen} />
    );
    const user = userEvent.setup();
    await user.click(within(rows()[0]).getByRole("combobox", { name: "intake_channels.form.field_type" }));
    await user.click(await screen.findByRole("option", { name: "intake_channels.form.types.textarea" }));
    expect(last(seen)[0]).toMatchObject({ type: "textarea", maps_to: PROPERTY });
  });

  it("offers the original property again after another target was picked", async () => {
    const seen: TFormField[][] = [];
    render(
      <Harness initial={[{ ...newField(0, "text"), id: "plan", label: "Plan", maps_to: PROPERTY }]} seen={seen} />
    );
    const user = userEvent.setup();
    const mapping = () => within(rows()[0]).getByRole("combobox", { name: "intake_channels.form.maps_to" });
    await user.click(mapping());
    await user.click(await screen.findByRole("option", { name: "intake_channels.form.mapping.none" }));
    expect(last(seen)[0].maps_to).toBe("");
    await user.click(mapping());
    await user.click(await screen.findByRole("option", { name: "intake_channels.form.mapping.property" }));
    expect(last(seen)[0].maps_to).toBe(PROPERTY);
  });

  it("shows a problem on the field's own row", () => {
    render(
      <FormFieldsEditor
        fields={[newField(0), { ...newField(1), id: "second" }]}
        rowErrors={{ 1: "label: Required." }}
        onChange={() => undefined}
      />
    );
    expect(within(rows()[0]).queryByTestId("form-field-error")).toBeNull();
    expect(within(rows()[1]).getByTestId("form-field-error").textContent).toBe("label: Required.");
  });
});
