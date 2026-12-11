/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CustomerServiceError } from "@plane/services";
import { makeClock, makeTimer } from "@/components/sla/test-utils";
import { CustomerStore } from "@/store/customer.store";
import { fakeCustomerService, makeCustomer, makeOption, makeProperty, makeRequest, makeWorkItem } from "./test-utils";

const mocks = vi.hoisted(() => ({
  store: undefined as unknown,
  setToast: vi.fn(),
  projectRole: 15,
  listTimers: vi.fn(),
}));

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) => (params ? `${key} ${JSON.stringify(params)}` : key),
  }),
}));
vi.mock("@plane/blocks/toast", () => ({ setToast: mocks.setToast }));
vi.mock("@/hooks/store/use-customer", () => ({ useCustomer: () => mocks.store }));
vi.mock("@/hooks/store/use-member", () => ({
  useMember: () => ({
    getUserDetails: (id: string) => ({ id, display_name: id === "u1" ? "Dana" : id }),
    workspace: { getWorkspaceMemberIds: () => ["u1"] },
  }),
}));
vi.mock("@/hooks/store/use-project", () => ({
  useProject: () => ({
    joinedProjectIds: ["p1", "p2"],
    getPartialProjectById: (id: string) => ({ id, name: id === "p1" ? "Nexus" : "Ops", identifier: id.toUpperCase() }),
  }),
}));
vi.mock("@/hooks/store/user", () => ({
  useUserPermissions: () => ({
    workspaceProjectsPermissions: { acme: { p1: mocks.projectRole, p2: 5 } },
    getWorkspaceRoleByWorkspaceSlug: () => 15,
  }),
}));

vi.mock("@/components/portal/customer-portal-tab", () => ({
  CustomerPortalTab: (props: { customerId: string; isWorkspaceAdmin: boolean }) => (
    <div data-testid="portal-tab">
      portal for {props.customerId} {props.isWorkspaceAdmin ? "admin" : "member"}
    </div>
  ),
}));

vi.mock("@/components/portal/customer-requests-notice", () => ({
  CustomerRequestsPortalNotice: (props: { customerId: string }) => (
    <div data-testid="requests-portal-notice">notice for {props.customerId}</div>
  ),
}));

vi.mock("@/components/sla/service", () => ({ slaService: { listTimers: mocks.listTimers } }));

// oxlint-disable-next-line import/first -- the module under test must load after the mocks
import { CustomerDetail } from "./customer-detail";

const acme = makeCustomer("c1", {
  name: "Acme",
  email: "ops@acme.test",
  stage: "lead",
  customer_request_count: 2,
  description_stripped: "Our first customer",
});
const tier = makeProperty("p1", {
  display_name: "Tier",
  property_type: "OPTION",
  options: [makeOption("o1", "Gold")],
});
const owner = makeProperty("p2", { display_name: "Owner", property_type: "RELATION", relation_type: "USER" });
const vip = makeProperty("p3", { display_name: "VIP", property_type: "BOOLEAN" });
const sso = makeRequest("r1", { name: "SSO", link: "https://crm.test/1", work_item_ids: ["w1"] });
const exportRequest = makeRequest("r2", { name: "CSV export", description_stripped: "Monthly" });
const bug = makeWorkItem("w1", { name: "Login broken", sequence_id: 12 });

function setup(overrides: Parameters<typeof fakeCustomerService>[0] = {}, canManageProperties = false) {
  const service = fakeCustomerService({
    retrieve: vi.fn().mockResolvedValue(acme),
    listProperties: vi.fn().mockResolvedValue([tier, owner, vip]),
    getValues: vi.fn().mockResolvedValue({ p1: ["o1"], p2: ["u1"] }),
    listRequests: vi.fn().mockResolvedValue([sso, exportRequest]),
    listWorkItems: vi.fn().mockResolvedValue([bug]),
    ...overrides,
  });
  mocks.store = new CustomerStore({ service });
  render(
    <MemoryRouter>
      <CustomerDetail workspaceSlug="acme" customerId="c1" canManageProperties={canManageProperties} />
    </MemoryRouter>
  );
  return service;
}

const openTab = (name: RegExp) => fireEvent.click(screen.getByRole("tab", { name }));

describe("CustomerDetail", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.projectRole = 15;
    mocks.listTimers.mockResolvedValue({ results: [], nextCursor: null });
  });

  it("shows the overview with details and custom property values", async () => {
    setup();
    expect(await screen.findByRole("heading", { name: "Acme" })).toBeTruthy();
    expect(screen.getByText("ops@acme.test")).toBeTruthy();
    expect(screen.getByText("Our first customer")).toBeTruthy();
    const values = within(await screen.findByTestId("customer-property-values"));
    await waitFor(() => expect(values.getByText("Gold")).toBeTruthy());
    expect(values.getByText("Dana")).toBeTruthy();
    // VIP has no value.
    expect(values.getByText("VIP").nextElementSibling?.textContent).toBe("customers.value.not_set");
    expect(screen.queryByRole("link", { name: "customers.detail.overview.manage_properties" })).toBeNull();
  });

  it("opens the Portal tab only when chosen", async () => {
    setup();
    await screen.findByRole("heading", { name: "Acme" });
    expect(screen.queryByTestId("portal-tab")).toBeNull();
    openTab(/portal.customer.tab/);
    expect((await screen.findByTestId("portal-tab")).textContent).toBe("portal for c1 member");
  });

  it("puts the portal visibility notice on the Requests tab", async () => {
    setup();
    await screen.findByRole("heading", { name: "Acme" });
    expect(screen.queryByTestId("requests-portal-notice")).toBeNull();
    openTab(/customers.detail.tabs.requests/);
    expect((await screen.findByTestId("requests-portal-notice")).textContent).toBe("notice for c1");
  });

  it("links admins to the property settings", async () => {
    setup({}, true);
    const link = await screen.findByRole("link", { name: "customers.detail.overview.manage_properties" });
    expect(link.getAttribute("href")).toBe("/acme/settings/customer-properties/");
  });

  it("lists the requests with their link, details and work items", async () => {
    setup();
    await screen.findByRole("heading", { name: "Acme" });
    openTab(/customers.detail.tabs.requests/);

    const [first, second] = await screen.findAllByTestId("customer-request");
    expect(within(first).getByText("SSO")).toBeTruthy();
    expect(within(first).getByRole("link", { name: "https://crm.test/1" })).toBeTruthy();
    await waitFor(() => expect(within(first).getByRole("link", { name: "NX-12 Login broken" })).toBeTruthy());
    expect(within(second).getByText("Monthly")).toBeTruthy();
    expect(within(second).getByText("customers.requests.no_items")).toBeTruthy();
  });

  it("shows each request's SLA status to workspace admins, from one timers call", async () => {
    mocks.listTimers.mockResolvedValue({
      results: [
        makeTimer("t1", {
          customer_request: { id: "r1", name: "SSO" },
          resolution: makeClock({ status: "breached", remaining_seconds: -60 }),
        }),
      ],
      nextCursor: null,
    });
    setup({}, true);
    await screen.findByRole("heading", { name: "Acme" });
    openTab(/customers.detail.tabs.requests/);

    const [first, second] = await screen.findAllByTestId("customer-request");
    await waitFor(() => expect(within(first).getByTestId("customer-request-sla")).toBeTruthy());
    expect(within(first).getByTestId("sla-clock-resolution").getAttribute("data-status")).toBe("breached");
    expect(within(second).queryByTestId("customer-request-sla")).toBeNull();
    expect(mocks.listTimers).toHaveBeenCalledWith("acme", { customer_id: "c1", cursor: null, perPage: 100 });
  });

  it("does not ask for SLA timers for members", async () => {
    setup();
    await screen.findByRole("heading", { name: "Acme" });
    openTab(/customers.detail.tabs.requests/);
    await screen.findAllByTestId("customer-request");
    expect(screen.queryByTestId("customer-request-sla")).toBeNull();
    expect(mocks.listTimers).not.toHaveBeenCalled();
  });

  it("deletes a request after confirming", async () => {
    const service = setup();
    await screen.findByRole("heading", { name: "Acme" });
    openTab(/customers.detail.tabs.requests/);
    await screen.findAllByTestId("customer-request");

    fireEvent.click(screen.getByRole("button", { name: "customers.requests.actions.delete: CSV export" }));
    fireEvent.click(await screen.findByRole("button", { name: "customers.requests.delete_dialog.confirm" }));

    await waitFor(() => expect(service.removeRequest).toHaveBeenCalledWith("acme", "c1", "r2"));
    await waitFor(() => expect(screen.getAllByTestId("customer-request")).toHaveLength(1));
  });

  it("adds a request", async () => {
    const service = setup({ createRequest: vi.fn().mockResolvedValue(makeRequest("r3", { name: "Audit log" })) });
    await screen.findByRole("heading", { name: "Acme" });
    openTab(/customers.detail.tabs.requests/);
    await screen.findAllByTestId("customer-request");

    fireEvent.click(screen.getByRole("button", { name: "customers.requests.add" }));
    fireEvent.change(await screen.findByLabelText(/customers.requests.form.name/), { target: { value: "Audit log" } });
    fireEvent.change(screen.getByLabelText(/customers.requests.form.link/), { target: { value: "not a url" } });
    fireEvent.click(screen.getAllByRole("button", { name: "customers.requests.add" }).at(-1)!);
    expect(await screen.findByText("customers.form.validation.url_invalid")).toBeTruthy();
    expect(service.createRequest).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText(/customers.requests.form.link/), { target: { value: "" } });
    fireEvent.click(screen.getAllByRole("button", { name: "customers.requests.add" }).at(-1)!);

    await waitFor(() =>
      expect(service.createRequest).toHaveBeenCalledWith("acme", "c1", { name: "Audit log", link: null })
    );
    await waitFor(() => expect(screen.getAllByTestId("customer-request")).toHaveLength(3));
  });

  it("turns a request into a work item in a project the user can add to", async () => {
    const service = setup({
      convertRequest: vi.fn().mockResolvedValue({
        work_item: {
          id: "w9",
          name: "SSO",
          sequence_id: 9,
          project_id: "p1",
          project__identifier: "NX",
          state_id: null,
          priority: "none",
        },
        customer_request: makeRequest("r1", { name: "SSO", work_item_ids: ["w1", "w9"] }),
      }),
    });
    await screen.findByRole("heading", { name: "Acme" });
    openTab(/customers.detail.tabs.requests/);
    await screen.findAllByTestId("customer-request");

    fireEvent.click(screen.getByRole("button", { name: "customers.requests.actions.convert: SSO" }));
    // Only p1 is offered: the user is a guest in p2. With one choice it is picked already.
    fireEvent.click(await screen.findByRole("button", { name: "customers.requests.convert_dialog.create" }));

    await waitFor(() => expect(service.convertRequest).toHaveBeenCalledWith("acme", "c1", "r1", { project_id: "p1" }));
    expect(mocks.setToast).toHaveBeenCalledWith({
      type: "success",
      title: 'customers.requests.toasts.converted {"id":"NX-9"}',
    });
  });

  it("explains when the user cannot add work items to any project", async () => {
    mocks.projectRole = 5;
    setup();
    await screen.findByRole("heading", { name: "Acme" });
    openTab(/customers.detail.tabs.requests/);
    await screen.findAllByTestId("customer-request");

    fireEvent.click(screen.getByRole("button", { name: "customers.requests.actions.convert: SSO" }));

    expect(await screen.findByText("customers.requests.convert_dialog.no_projects")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "customers.requests.convert_dialog.create" })).toBeNull();
  });

  it("lists the linked work items and unlinks one after confirming", async () => {
    const service = setup();
    await screen.findByRole("heading", { name: "Acme" });
    openTab(/customers.detail.tabs.work_items/);

    const link = await screen.findByRole("link", { name: /Login broken/ });
    expect(link.getAttribute("href")).toBe("/acme/browse/NX-12/");
    expect(screen.getByText("Todo")).toBeTruthy();

    service.listWorkItems.mockResolvedValue([]);
    fireEvent.click(screen.getByRole("button", { name: 'customers.work_items.unlink_aria {"id":"NX-12"}' }));
    fireEvent.click(await screen.findByRole("button", { name: "customers.work_items.unlink" }));

    await waitFor(() => expect(service.unlinkWorkItem).toHaveBeenCalledWith("acme", "c1", "w1", undefined));
    expect(await screen.findByText("customers.work_items.empty")).toBeTruthy();
  });

  it("says when the customer does not exist", async () => {
    setup({ retrieve: vi.fn().mockRejectedValue(new CustomerServiceError(404, { detail: "Not found." })) });
    expect(await screen.findByText("customers.detail.not_found")).toBeTruthy();
  });

  it("deletes the customer after confirming", async () => {
    const service = setup();
    await screen.findByRole("heading", { name: "Acme" });
    fireEvent.click(screen.getByRole("button", { name: "customers.detail.delete" }));
    fireEvent.click(await screen.findByRole("button", { name: "customers.delete_dialog.confirm" }));
    await waitFor(() => expect(service.remove).toHaveBeenCalledWith("acme", "c1"));
  });
});
