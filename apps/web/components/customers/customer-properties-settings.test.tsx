/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CustomerServiceError } from "@plane/services";
import { CustomerStore } from "@/store/customer.store";
import { fakeCustomerService, makeOption, makeProperty } from "./test-utils";

const mocks = vi.hoisted(() => ({ store: undefined as unknown, setToast: vi.fn() }));

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) => (params ? `${key} ${JSON.stringify(params)}` : key),
  }),
}));
vi.mock("@plane/blocks/toast", () => ({ setToast: mocks.setToast }));
vi.mock("@/hooks/store/use-customer", () => ({ useCustomer: () => mocks.store }));

// oxlint-disable-next-line import/first -- the module under test must load after the mocks
import { CustomerPropertiesSettings } from "./customer-properties-settings";
// oxlint-disable-next-line import/first
import { validateProperty } from "./property-form-dialog";

const tier = makeProperty("p1", {
  display_name: "Tier",
  property_type: "OPTION",
  is_required: true,
  options: [makeOption("o1", "Gold"), makeOption("o2", "Silver")],
});
const owner = makeProperty("p2", {
  display_name: "Owner",
  property_type: "RELATION",
  relation_type: "USER",
  is_active: false,
});

function setup(overrides: Parameters<typeof fakeCustomerService>[0] = {}) {
  const service = fakeCustomerService({ listProperties: vi.fn().mockResolvedValue([tier, owner]), ...overrides });
  mocks.store = new CustomerStore({ service });
  render(<CustomerPropertiesSettings workspaceSlug="acme" />);
  return service;
}

const row = (name: string) => within(screen.getByText(name).closest("tr")!);

describe("validateProperty", () => {
  it("needs a name, and an option property at least one option with distinct names", () => {
    expect(validateProperty("Tier", "TEXT", [])).toEqual({});
    expect(validateProperty(" ", "TEXT", []).display_name).toBe("customers.properties.form.name_required");
    expect(validateProperty("Tier", "OPTION", [{ key: "a", name: " " }]).options).toBe(
      "customers.properties.form.options_required"
    );
    expect(
      validateProperty("Tier", "OPTION", [
        { key: "a", name: "Gold" },
        { key: "b", name: "gold " },
      ]).options
    ).toBe("customers.properties.form.duplicate_option");
  });
});

describe("CustomerPropertiesSettings", () => {
  beforeEach(() => vi.clearAllMocks());

  it("lists each property with its type, options and flags", async () => {
    setup();
    await screen.findByText("Tier");
    expect(row("Tier").getByText(/customers.properties.type.OPTION/)).toBeTruthy();
    expect(row("Tier").getByText(/customers.properties.options_count {"count":2}/)).toBeTruthy();
    expect(row("Owner").getByText(/customers.properties.relation_type.USER/)).toBeTruthy();
    expect(row("Owner").getByText("customers.properties.status.inactive")).toBeTruthy();
  });

  it("shows the empty state", async () => {
    setup({ listProperties: vi.fn().mockResolvedValue([]) });
    expect(await screen.findByText("customers.properties.empty")).toBeTruthy();
  });

  it("shows a load failure", async () => {
    setup({ listProperties: vi.fn().mockRejectedValue(new CustomerServiceError(403, {})) });
    expect(await screen.findByRole("alert")).toBeTruthy();
  });

  it("adds a text property", async () => {
    const service = setup({ createProperty: vi.fn().mockResolvedValue(makeProperty("p3", { display_name: "Plan" })) });
    await screen.findByText("Tier");
    fireEvent.click(screen.getByRole("button", { name: "customers.properties.add" }));
    const name = await screen.findByLabelText(/customers.properties.form.display_name/);

    fireEvent.click(screen.getAllByRole("button", { name: "customers.properties.add" }).at(-1)!);
    expect(await screen.findByText("customers.properties.form.name_required")).toBeTruthy();
    expect(service.createProperty).not.toHaveBeenCalled();

    fireEvent.change(name, { target: { value: " Plan " } });
    fireEvent.click(screen.getAllByRole("button", { name: "customers.properties.add" }).at(-1)!);

    await waitFor(() =>
      expect(service.createProperty).toHaveBeenCalledWith("acme", {
        display_name: "Plan",
        description: null,
        property_type: "TEXT",
        is_required: false,
        is_multi: false,
        is_active: true,
      })
    );
    expect(await screen.findByText("Plan")).toBeTruthy();
  });

  it("renames, adds and removes options of an option property", async () => {
    const service = setup({
      updateProperty: vi.fn().mockImplementation(async () => ({
        ...tier,
        options: [makeOption("o1", "Platinum"), makeOption("o3", "Bronze")],
      })),
    });
    await screen.findByText("Tier");
    fireEvent.click(row("Tier").getByRole("button", { name: "customers.properties.actions.edit: Tier" }));

    // Removing an existing option asks first, then removes it at once.
    fireEvent.click(
      await screen.findByRole("button", { name: 'customers.properties.form.remove_option {"name":"Silver"}' })
    );
    fireEvent.click(screen.getByRole("button", { name: "customers.properties.option_dialog.confirm" }));
    await waitFor(() => expect(service.removePropertyOption).toHaveBeenCalledWith("acme", "p1", "o2"));
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: 'customers.properties.form.remove_option {"name":"Silver"}' })
      ).toBeNull()
    );

    fireEvent.change(screen.getByLabelText('customers.properties.form.option_label {"number":1}'), {
      target: { value: "Platinum" },
    });
    fireEvent.click(screen.getByRole("button", { name: "customers.properties.form.add_option" }));
    fireEvent.change(screen.getByLabelText('customers.properties.form.option_label {"number":2}'), {
      target: { value: "Bronze" },
    });
    fireEvent.click(screen.getByRole("button", { name: "customers.form.save" }));

    await waitFor(() =>
      expect(service.updateProperty).toHaveBeenCalledWith("acme", "p1", {
        options: [{ id: "o1", name: "Platinum" }, { name: "Bronze" }],
      })
    );
  });

  it("deletes a property after confirming", async () => {
    const service = setup();
    await screen.findByText("Tier");
    fireEvent.click(row("Owner").getByRole("button", { name: "customers.properties.actions.delete: Owner" }));
    fireEvent.click(await screen.findByRole("button", { name: "customers.properties.delete_dialog.confirm" }));
    await waitFor(() => expect(service.removeProperty).toHaveBeenCalledWith("acme", "p2"));
    await waitFor(() => expect(screen.queryByText("Owner")).toBeNull());
  });
});
