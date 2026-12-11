/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CustomerServiceError } from "@plane/services";
import { CustomerStore } from "@/store/customer.store";
import { fakeCustomerService, makeCustomer, makeProperty } from "./test-utils";

const mocks = vi.hoisted(() => ({ store: undefined as unknown, setToast: vi.fn() }));

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) => (params ? `${key} ${JSON.stringify(params)}` : key),
  }),
}));
vi.mock("@plane/blocks/toast", () => ({ setToast: mocks.setToast }));
vi.mock("@/hooks/store/use-customer", () => ({ useCustomer: () => mocks.store }));
vi.mock("@/hooks/store/use-member", () => ({
  useMember: () => ({
    getUserDetails: (id: string) => ({ id, display_name: `Member ${id}` }),
    workspace: { getWorkspaceMemberIds: () => ["u1", "u2"] },
  }),
}));

// oxlint-disable-next-line import/first -- the module under test must load after the mocks
import { CustomerFormDialog, validateCustomerFields } from "./customer-form-dialog";

const plan = makeProperty("p1", { display_name: "Plan", property_type: "TEXT", is_required: true });
const seats = makeProperty("p2", { display_name: "Seats", property_type: "DECIMAL" });
const hidden = makeProperty("p3", { display_name: "Legacy", is_active: false });
const files = makeProperty("p4", { display_name: "Contract file", property_type: "FILE" });

function setup(props: { customer?: ReturnType<typeof makeCustomer> } = {}, overrides = {}) {
  const service = fakeCustomerService({
    listProperties: vi.fn().mockResolvedValue([plan, seats, hidden, files]),
    create: vi.fn().mockImplementation(async (_slug: string, data: { name: string }) => makeCustomer("new", data)),
    update: vi.fn().mockImplementation(async (_slug: string, id: string, data: object) => makeCustomer(id, data)),
    ...overrides,
  });
  mocks.store = new CustomerStore({ service });
  const onClose = vi.fn();
  const onSaved = vi.fn();
  render(<CustomerFormDialog workspaceSlug="acme" customer={props.customer} onClose={onClose} onSaved={onSaved} />);
  return { service, onClose, onSaved };
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// A required field's label ends in an asterisk.
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(new RegExp(`^${escape(label)}`)), { target: { value } });
const submit = (name = "customers.form.create") => fireEvent.click(screen.getByRole("button", { name }));

describe("validateCustomerFields", () => {
  const blank = {
    name: "Acme",
    email: "",
    website_url: "",
    domain: "",
    employees: "",
    stage: "",
    contract_status: "",
    revenue: "",
    description: "",
  };

  it("needs a name and checks the email, website and head count", () => {
    expect(validateCustomerFields(blank)).toEqual({});
    expect(validateCustomerFields({ ...blank, name: "  " }).name).toBe("customers.form.validation.name_required");
    expect(validateCustomerFields({ ...blank, email: "not-an-email" }).email).toBeTruthy();
    expect(validateCustomerFields({ ...blank, website_url: "acme" }).website_url).toBeTruthy();
    expect(validateCustomerFields({ ...blank, website_url: "acme.test" })).toEqual({});
    expect(validateCustomerFields({ ...blank, employees: "-3" }).employees).toBeTruthy();
    expect(validateCustomerFields({ ...blank, employees: "12.5" }).employees).toBeTruthy();
    expect(validateCustomerFields({ ...blank, employees: "120" })).toEqual({});
  });
});

describe("CustomerFormDialog", () => {
  beforeEach(() => vi.clearAllMocks());

  it("shows the active custom properties, and says which ones are set elsewhere", async () => {
    setup();
    expect(await screen.findByLabelText(/Plan/)).toBeTruthy();
    expect(screen.getByLabelText(/Seats/)).toBeTruthy();
    expect(screen.queryByLabelText(/Legacy/)).toBeNull();
    expect(screen.getByText("Contract file")).toBeTruthy();
    expect(screen.getByText("customers.value.unsupported")).toBeTruthy();
  });

  it("refuses to send an invalid form", async () => {
    const { service } = setup();
    await screen.findByLabelText(/Plan/);
    type("customers.fields.email", "nope");
    type("customers.fields.website_url", "not a site");

    submit();

    expect(await screen.findByText("customers.form.validation.name_required")).toBeTruthy();
    expect(screen.getByText("customers.form.validation.email_invalid")).toBeTruthy();
    expect(screen.getByText('customers.form.validation.required {"name":"Plan"}')).toBeTruthy();
    expect(screen.getByText("customers.form.validation.url_invalid")).toBeTruthy();
    expect(service.create).not.toHaveBeenCalled();
  });

  it("adds the customer, then its custom property values", async () => {
    const { service, onSaved, onClose } = setup();
    await screen.findByLabelText(/Plan/);
    type("customers.fields.name", "  Globex ");
    type("customers.fields.email", "ops@globex.test");
    type("customers.fields.employees", "40");
    type("customers.fields.description", "Big <one>\nSecond line");
    type("Plan", "Enterprise");
    type("Seats", "25");

    submit();

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(service.create).toHaveBeenCalledWith("acme", {
      name: "Globex",
      email: "ops@globex.test",
      website_url: null,
      domain: null,
      employees: 40,
      stage: null,
      contract_status: null,
      revenue: null,
      description_html: "<p>Big &lt;one&gt;</p><p>Second line</p>",
    });
    expect(service.setValues).toHaveBeenCalledWith("acme", "new", { p1: ["Enterprise"], p2: ["25"] });
    expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ id: "new" }));
    expect(mocks.setToast).toHaveBeenCalledWith({ type: "success", title: "customers.toasts.created" });
  });

  it("sends only what changed when editing", async () => {
    const customer = makeCustomer("c1", { name: "Acme", email: "a@acme.test", employees: 5 });
    const { service, onClose } = setup(
      { customer },
      { getValues: vi.fn().mockResolvedValue({ p1: ["Pro"], p2: ["3"] }) }
    );
    await waitFor(() => expect((screen.getByLabelText(/Plan/) as HTMLInputElement).value).toBe("Pro"));
    type("customers.fields.employees", "6");
    type("Seats", "4");

    submit("customers.form.save");

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(service.update).toHaveBeenCalledWith("acme", "c1", { employees: 6 });
    expect(service.setValues).toHaveBeenCalledWith("acme", "c1", { p2: ["4"] });
  });

  it("closes without a request when nothing changed", async () => {
    const customer = makeCustomer("c1", { name: "Acme" });
    const { service, onClose } = setup({ customer }, { getValues: vi.fn().mockResolvedValue({ p1: ["Pro"] }) });
    await waitFor(() => expect((screen.getByLabelText(/Plan/) as HTMLInputElement).value).toBe("Pro"));

    submit("customers.form.save");

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(service.update).not.toHaveBeenCalled();
    expect(service.setValues).not.toHaveBeenCalled();
  });

  it("shows the API's refusal and stays open", async () => {
    const refusal = new CustomerServiceError(400, { error: "Taken", code: "CUSTOMER_NAME_EXISTS" });
    const { onClose } = setup({}, { create: vi.fn().mockRejectedValue(refusal) });
    await screen.findByLabelText(/Plan/);
    type("customers.fields.name", "Acme");
    type("Plan", "Pro");

    submit();

    await waitFor(() =>
      expect(mocks.setToast).toHaveBeenCalledWith({
        type: "error",
        title: "customers.toasts.create_failed",
        message: "customers.errors.CUSTOMER_NAME_EXISTS",
      })
    );
    expect(onClose).not.toHaveBeenCalled();
  });

  it("keeps the customer it added when only the values were refused, and does not add it twice", async () => {
    const { service, onClose } = setup(
      {},
      {
        setValues: vi
          .fn()
          .mockRejectedValueOnce(new CustomerServiceError(400, { error: "Plan: bad" }))
          .mockResolvedValueOnce({ p1: ["Pro"] }),
      }
    );
    await screen.findByLabelText(/Plan/);
    type("customers.fields.name", "Acme");
    type("Plan", "Pro");

    submit();
    await waitFor(() =>
      expect(mocks.setToast).toHaveBeenCalledWith(expect.objectContaining({ title: "customers.toasts.values_failed" }))
    );
    expect(onClose).not.toHaveBeenCalled();

    submit();
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(service.create).toHaveBeenCalledTimes(1);
    expect(service.setValues).toHaveBeenCalledTimes(2);
  });
});
