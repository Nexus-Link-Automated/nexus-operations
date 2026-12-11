/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CustomerServiceError } from "@plane/services";
import { CustomerStore } from "@/store/customer.store";
import { fakeCustomerService, listPage, makeCustomer } from "./test-utils";

const mocks = vi.hoisted(() => ({
  store: undefined as unknown,
  setToast: vi.fn(),
  role: 15 as number | undefined,
  archivedAt: null as string | null,
}));

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) => (params ? `${key} ${JSON.stringify(params)}` : key),
  }),
}));
vi.mock("@plane/blocks/toast", () => ({ setToast: mocks.setToast }));
vi.mock("@/hooks/store/use-customer", () => ({ useCustomer: () => mocks.store }));
vi.mock("@/hooks/use-debounce", () => ({ default: <T,>(value: T) => value }));
vi.mock("@/hooks/store/user", () => ({
  useUserPermissions: () => ({ getWorkspaceRoleByWorkspaceSlug: () => mocks.role }),
}));
vi.mock("@/hooks/store/use-issue-detail", () => ({
  useIssueDetail: () => ({ issue: { getIssueById: () => ({ id: "w1", archived_at: mocks.archivedAt }) } }),
}));

// oxlint-disable-next-line import/first -- the module under test must load after the mocks
import { WorkItemCustomersPanel } from "./work-item-customers-panel";

const acme = makeCustomer("c1", { name: "Acme" });
const globex = makeCustomer("c2", { name: "Globex" });

function setup(overrides: Parameters<typeof fakeCustomerService>[0] = {}) {
  const service = fakeCustomerService({
    listForWorkItem: vi.fn().mockResolvedValue([acme]),
    list: vi.fn().mockResolvedValue(listPage([acme, globex])),
    ...overrides,
  });
  mocks.store = new CustomerStore({ service });
  render(
    <MemoryRouter>
      <WorkItemCustomersPanel workspaceSlug="acme" issueId="w1" />
    </MemoryRouter>
  );
  return service;
}

describe("WorkItemCustomersPanel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.role = 15;
    mocks.archivedAt = null;
  });

  it("is hidden from guests and asks the API nothing", async () => {
    mocks.role = 5;
    const service = setup();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryByRole("region", { name: "customers.panel.title" })).toBeNull();
    expect(screen.queryByText("customers.panel.title")).toBeNull();
    expect(service.listForWorkItem).not.toHaveBeenCalled();
  });

  it("is hidden until the workspace role is known", async () => {
    mocks.role = undefined;
    const service = setup();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryByText("customers.panel.title")).toBeNull();
    expect(service.listForWorkItem).not.toHaveBeenCalled();
  });

  it("lists the work item's customers, each opening the customer", async () => {
    const service = setup();
    const link = await screen.findByRole("link", { name: "Acme" });
    expect(link.getAttribute("href")).toBe("/acme/customers/c1/");
    expect(service.listForWorkItem).toHaveBeenCalledWith("acme", "w1");
  });

  it("says when no customer is linked", async () => {
    setup({ listForWorkItem: vi.fn().mockResolvedValue([]) });
    expect(await screen.findByText("customers.panel.empty")).toBeTruthy();
  });

  it("links a customer found by search, leaving out the ones already linked", async () => {
    const service = setup({
      listForWorkItem: vi.fn().mockResolvedValueOnce([acme]).mockResolvedValue([acme, globex]),
    });
    await screen.findByRole("link", { name: "Acme" });

    fireEvent.click(screen.getByRole("button", { name: "customers.panel.add" }));
    fireEvent.change(screen.getByLabelText("customers.panel.search_placeholder"), { target: { value: "glo" } });
    await waitFor(() =>
      expect(service.list).toHaveBeenLastCalledWith("acme", { search: "glo", order_by: "name", per_page: 20 })
    );
    expect(screen.queryByRole("button", { name: "Acme" })).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: "Globex" }));

    await waitFor(() => expect(service.linkWorkItems).toHaveBeenCalledWith("acme", "c2", ["w1"]));
    expect(await screen.findByRole("link", { name: "Globex" })).toBeTruthy();
    expect(mocks.setToast).toHaveBeenCalledWith({ type: "success", title: 'customers.panel.linked {"name":"Globex"}' });
  });

  it("unlinks a customer", async () => {
    const service = setup();
    await screen.findByRole("link", { name: "Acme" });

    fireEvent.click(screen.getByRole("button", { name: 'customers.panel.unlink_aria {"name":"Acme"}' }));

    await waitFor(() => expect(service.unlinkWorkItem).toHaveBeenCalledWith("acme", "c1", "w1"));
    expect(await screen.findByText("customers.panel.empty")).toBeTruthy();
  });

  it("shows a refused unlink and keeps the customer", async () => {
    setup({ unlinkWorkItem: vi.fn().mockRejectedValue(new CustomerServiceError(403, { detail: "No." })) });
    await screen.findByRole("link", { name: "Acme" });

    fireEvent.click(screen.getByRole("button", { name: 'customers.panel.unlink_aria {"name":"Acme"}' }));

    await waitFor(() =>
      expect(mocks.setToast).toHaveBeenCalledWith({
        type: "error",
        title: "customers.panel.unlink_failed",
        message: "customers.errors.forbidden",
      })
    );
    expect(screen.getByRole("link", { name: "Acme" })).toBeTruthy();
  });

  it("shows an archived work item's customers without the actions", async () => {
    mocks.archivedAt = "2026-12-01T00:00:00Z";
    setup();
    await screen.findByRole("link", { name: "Acme" });
    expect(screen.queryByRole("button", { name: "customers.panel.add" })).toBeNull();
    expect(screen.queryByRole("button", { name: 'customers.panel.unlink_aria {"name":"Acme"}' })).toBeNull();
  });
});
