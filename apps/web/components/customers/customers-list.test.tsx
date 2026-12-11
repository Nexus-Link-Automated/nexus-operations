/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CustomerServiceError } from "@plane/services";
import { CustomerStore } from "@/store/customer.store";
import { fakeCustomerService, listPage, makeCustomer, makeOption, makeProperty } from "./test-utils";

const mocks = vi.hoisted(() => ({ store: undefined as unknown, setToast: vi.fn() }));

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) => (params ? `${key} ${JSON.stringify(params)}` : key),
  }),
}));
vi.mock("@plane/blocks/toast", () => ({ setToast: mocks.setToast }));
vi.mock("@/hooks/store/use-customer", () => ({ useCustomer: () => mocks.store }));
vi.mock("@/hooks/store/use-member", () => ({
  useMember: () => ({ getUserDetails: () => undefined, workspace: { getWorkspaceMemberIds: () => [] } }),
}));
// The list's search is debounced; the tests see each keystroke at once.
vi.mock("@/hooks/use-debounce", () => ({ default: <T,>(value: T) => value }));

// oxlint-disable-next-line import/first -- the module under test must load after the mocks
import { CustomersList } from "./customers-list";

const acme = makeCustomer("c1", {
  name: "Acme",
  email: "ops@acme.test",
  stage: "closed_won",
  contract_status: "active",
  domain: "Retail",
  employees: 500,
  customer_request_count: 3,
});
const globex = makeCustomer("c2", { name: "Globex", stage: "imported-stage" });
const tier = makeProperty("p1", {
  display_name: "Tier",
  property_type: "OPTION",
  options: [makeOption("o1", "Gold"), makeOption("o2", "Silver")],
});

function setup(overrides: Parameters<typeof fakeCustomerService>[0] = {}) {
  const service = fakeCustomerService({
    list: vi.fn().mockResolvedValue(listPage([acme, globex])),
    listProperties: vi.fn().mockResolvedValue([tier]),
    ...overrides,
  });
  mocks.store = new CustomerStore({ service });
  render(
    <MemoryRouter>
      <CustomersList workspaceSlug="acme" />
    </MemoryRouter>
  );
  return service;
}

const lastQuery = (service: ReturnType<typeof setup>) => service.list.mock.lastCall?.[1];

describe("CustomersList", () => {
  beforeEach(() => vi.clearAllMocks());

  it("shows each customer with its stage, contract, industry, size and request count, linking to it", async () => {
    const service = setup();
    const link = await screen.findByRole("link", { name: "Acme" });
    expect(link.getAttribute("href")).toBe("/acme/customers/c1/");
    const row = within(link.closest("tr")!);
    expect(row.getByText("ops@acme.test")).toBeTruthy();
    expect(row.getByText("customers.stage.closed_won")).toBeTruthy();
    expect(row.getByText("customers.contract_status.active")).toBeTruthy();
    expect(row.getByText("Retail")).toBeTruthy();
    expect(row.getByText("500")).toBeTruthy();
    expect(row.getByText("3")).toBeTruthy();
    // A stage from an import that is not one of Plane's is shown as stored.
    expect(screen.getByText("imported-stage")).toBeTruthy();
    expect(lastQuery(service)).toEqual({ search: "", order_by: "-created_at", page: 0, per_page: 25 });
  });

  it("searches as the user types and starts again at the first page", async () => {
    const service = setup({ list: vi.fn().mockResolvedValue(listPage([acme], 60, 3)) });
    await screen.findByRole("link", { name: "Acme" });
    fireEvent.click(screen.getByRole("button", { name: 'aria_labels.pagination.go_to_page {"page":2}' }));
    await waitFor(() => expect(lastQuery(service)?.page).toBe(1));

    fireEvent.change(screen.getByLabelText("customers.search_placeholder"), { target: { value: "acm" } });

    await waitFor(() => expect(lastQuery(service)).toMatchObject({ search: "acm", page: 0 }));
  });

  it("shows the page summary and moves between pages", async () => {
    const service = setup({ list: vi.fn().mockResolvedValue(listPage([acme, globex], 51, 3)) });
    expect(await screen.findByText('customers.pagination.summary {"from":1,"to":2,"total":51}')).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "aria_labels.pagination.next_page" }));

    await waitFor(() => expect(lastQuery(service)?.page).toBe(1));
  });

  it("hides the pager when everything fits on one page", async () => {
    setup();
    await screen.findByRole("link", { name: "Acme" });
    expect(screen.queryByRole("button", { name: "aria_labels.pagination.next_page" })).toBeNull();
  });

  it("invites the first customer when the workspace has none", async () => {
    const service = setup({ list: vi.fn().mockResolvedValue(listPage([])) });
    expect(await screen.findByText("customers.empty.title")).toBeTruthy();
    // Both the toolbar and the empty state offer to add one.
    expect(screen.getAllByRole("button", { name: "customers.add" })).toHaveLength(2);
    expect(service.list).toHaveBeenCalledTimes(1);
  });

  it("says nothing matches when a search finds no customer", async () => {
    const service = setup();
    await screen.findByRole("link", { name: "Acme" });
    service.list.mockResolvedValue(listPage([]));

    fireEvent.change(screen.getByLabelText("customers.search_placeholder"), { target: { value: "zzz" } });

    expect(await screen.findByText("customers.empty.no_match")).toBeTruthy();
    expect(screen.queryByText("customers.empty.title")).toBeNull();
  });

  it("offers a retry when the list fails to load", async () => {
    const service = setup({ list: vi.fn().mockRejectedValue(new CustomerServiceError(500, {})) });
    expect(await screen.findByRole("alert")).toBeTruthy();
    service.list.mockResolvedValue(listPage([acme]));

    fireEvent.click(screen.getByRole("button", { name: "customers.retry" }));

    expect(await screen.findByRole("link", { name: "Acme" })).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("offers a property filter for the workspace's properties", async () => {
    setup();
    await screen.findByRole("link", { name: "Acme" });
    expect(screen.getByRole("combobox", { name: "customers.filter.property" })).toBeTruthy();
  });

  it("opens the add dialog", async () => {
    setup();
    await screen.findByRole("link", { name: "Acme" });
    fireEvent.click(screen.getByRole("button", { name: "customers.add" }));
    expect(await screen.findByText("customers.form.create_title")).toBeTruthy();
  });
});
