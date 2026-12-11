/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PortalServiceError } from "@plane/services";
import type { TCustomerPortal, TPortalContact, TPortalSettings } from "@plane/types";

const mocks = vi.hoisted(() => ({ setToast: vi.fn() }));

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) => (params ? `${key} ${JSON.stringify(params)}` : key),
  }),
}));
vi.mock("@plane/blocks/toast", () => ({ setToast: mocks.setToast }));
vi.mock("@plane/blocks/dialog", () => ({
  ConfirmDialog: (props: { isOpen: boolean; title: string; handleSubmit: () => void }) =>
    props.isOpen ? (
      <div role="dialog">
        {props.title}
        <button onClick={props.handleSubmit}>confirm</button>
      </div>
    ) : null,
}));

// oxlint-disable-next-line import/first -- the module under test must load after the mocks
import { CustomerPortalTab } from "./customer-portal-tab";

const contact = (id: string, overrides: Partial<TPortalContact> = {}): TPortalContact => ({
  id,
  customer_id: "c1",
  email: `${id}@acme.test`,
  name: `Contact ${id}`,
  is_active: true,
  last_login_at: null,
  invited_at: null,
  created_at: "2026-12-01T00:00:00Z",
  ...overrides,
});

const settings = (overrides: Partial<TPortalSettings> = {}): TPortalSettings => ({
  enabled: true,
  display_name: "Acme Support",
  logo_url: "",
  intake_project_id: null,
  portal_url: "https://plane.test/spaces/portal/k3y/",
  email_configured: true,
  ...overrides,
});

const portal = (overrides: Partial<TCustomerPortal> = {}): TCustomerPortal => ({
  customer_id: "c1",
  enabled: true,
  workspace_enabled: true,
  portal_url: "https://plane.test/spaces/portal/k3y/",
  contacts: [contact("ada", { last_login_at: "2026-12-05T10:00:00Z" })],
  ...overrides,
});

function setup(overrides: Record<string, unknown> = {}, workspaceSettings = settings()) {
  const service = {
    settings: vi.fn().mockResolvedValue(workspaceSettings),
    customerPortal: vi.fn().mockResolvedValue(portal()),
    setCustomerPortal: vi.fn().mockResolvedValue(portal({ enabled: false })),
    addContact: vi.fn().mockResolvedValue(contact("bob")),
    updateContact: vi.fn().mockResolvedValue(contact("ada", { is_active: false })),
    removeContact: vi.fn().mockResolvedValue(undefined),
    inviteContact: vi.fn().mockResolvedValue(contact("ada", { invited_at: "2026-12-10T00:00:00Z" })),
    ...overrides,
  };
  render(
    <MemoryRouter>
      <CustomerPortalTab workspaceSlug="acme" customerId="c1" isWorkspaceAdmin service={service as never} />
    </MemoryRouter>
  );
  return service;
}

/** A promise the test settles itself. */
function deferred<T>() {
  let resolve: ((value: T) => void) | undefined;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve: (value: T) => resolve?.(value) };
}

const row = (name: string) => within(screen.getByText(name).closest("tr")!);

describe("CustomerPortalTab", () => {
  beforeEach(() => vi.clearAllMocks());

  it("shows the switch, the address and the contacts", async () => {
    const service = setup();
    await screen.findByText("Contact ada");
    expect(service.customerPortal).toHaveBeenCalledWith("acme", "c1");
    expect(screen.getByRole("switch", { name: "portal.customer.enable" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByText("https://plane.test/spaces/portal/k3y/")).toBeTruthy();
    expect(row("Contact ada").getByText("ada@acme.test")).toBeTruthy();
    expect(row("Contact ada").getByText("portal.contacts.active")).toBeTruthy();
  });

  it("says it is loading until both answers are in", async () => {
    const answer = deferred<TCustomerPortal>();
    setup({ customerPortal: vi.fn().mockReturnValue(answer.promise) });
    expect(screen.getByRole("status").textContent).toBe("portal.customer.loading");
    answer.resolve(portal());
    await screen.findByText("Contact ada");
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("shows the empty state", async () => {
    setup({ customerPortal: vi.fn().mockResolvedValue(portal({ contacts: [] })) });
    expect(await screen.findByText("portal.contacts.empty")).toBeTruthy();
  });

  it("shows a hint and offers no sign-in links when the workspace portal is off", async () => {
    setup({ customerPortal: vi.fn().mockResolvedValue(portal({ workspace_enabled: false })) });
    expect(await screen.findByText(/portal.customer.workspace_off/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "portal.customer.open_settings" }).getAttribute("href")).toBe(
      "/acme/settings/customer-portal/"
    );
    const invite = screen.getByRole("button", { name: /portal.contacts.invite_aria/ });
    expect(invite.hasAttribute("disabled") || invite.getAttribute("aria-disabled") === "true").toBe(true);
  });

  it("shows a retry after a failed load", async () => {
    const service = setup({
      customerPortal: vi.fn().mockRejectedValueOnce(new Error("x")).mockResolvedValue(portal()),
    });
    fireEvent.click(await screen.findByRole("button", { name: "portal.retry" }));
    await screen.findByText("Contact ada");
    expect(service.customerPortal).toHaveBeenCalledTimes(2);
  });

  it("turns the customer's portal off", async () => {
    const service = setup();
    fireEvent.click(await screen.findByRole("switch", { name: "portal.customer.enable" }));
    await waitFor(() => expect(service.setCustomerPortal).toHaveBeenCalledWith("acme", "c1", false));
    expect(mocks.setToast).toHaveBeenCalledWith(expect.objectContaining({ title: "portal.customer.toasts.disabled" }));
  });

  it("checks a new contact before sending it, then adds and invites", async () => {
    const service = setup();
    await screen.findByText("Contact ada");
    fireEvent.click(screen.getByRole("button", { name: "portal.contacts.add" }));
    expect(await screen.findByText("portal.contacts.errors.email_required")).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/portal.contacts.fields.email/), { target: { value: "not-an-email" } });
    fireEvent.click(screen.getByRole("button", { name: "portal.contacts.add" }));
    expect(await screen.findByText("portal.contacts.errors.email_invalid")).toBeTruthy();
    expect(service.addContact).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText(/portal.contacts.fields.email/), { target: { value: " bob@acme.test " } });
    fireEvent.change(screen.getByLabelText(/portal.contacts.fields.name/), { target: { value: "Bob" } });
    fireEvent.click(screen.getByRole("button", { name: "portal.contacts.add" }));
    await screen.findByText("Contact bob");
    expect(service.addContact).toHaveBeenCalledWith("acme", "c1", {
      email: "bob@acme.test",
      name: "Bob",
      invite: true,
    });
  });

  it.each([
    [new PortalServiceError(409, { code: "CONTACT_EXISTS" }), "portal.errors.CONTACT_EXISTS"],
    [new PortalServiceError(409, { code: "PORTAL_DISABLED" }), "portal.errors.PORTAL_DISABLED"],
    [new PortalServiceError(409, { code: "CUSTOMER_DISABLED" }), "portal.errors.CUSTOMER_DISABLED"],
    [new PortalServiceError(409, { code: "EMAIL_NOT_CONFIGURED" }), "portal.errors.EMAIL_NOT_CONFIGURED"],
    [new PortalServiceError(409, { code: "NO_BASE_URL" }), "portal.errors.NO_BASE_URL"],
    [new PortalServiceError(429, { code: "INVITE_TOO_SOON" }), "portal.errors.INVITE_TOO_SOON"],
    [new PortalServiceError(429, { code: "INVITE_LIMIT" }), "portal.errors.INVITE_LIMIT"],
    [new PortalServiceError(429, { detail: "Request was throttled." }), "portal.errors.too_many_requests"],
  ])("says in the form why the contact was not added (%s)", async (refusal, message) => {
    setup({ addContact: vi.fn().mockRejectedValue(refusal) });
    await screen.findByText("Contact ada");
    fireEvent.change(screen.getByLabelText(/portal.contacts.fields.email/), { target: { value: "gus@globex.test" } });
    fireEvent.click(screen.getByRole("button", { name: "portal.contacts.add" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(`${message} portal.contacts.not_added`);
    // Nothing was added, and what was typed stays to fix or retry.
    expect(screen.queryByText("Contact bob")).toBeNull();
    expect((screen.getByLabelText(/portal.contacts.fields.email/) as HTMLInputElement).value).toBe("gus@globex.test");
  });

  it("does not offer invites when email is not set up", async () => {
    const service = setup({}, settings({ email_configured: false }));
    await screen.findByText("Contact ada");
    expect(screen.getByText("portal.customer.email_off")).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/portal.contacts.fields.email/), { target: { value: "c@acme.test" } });
    fireEvent.click(screen.getByRole("button", { name: "portal.contacts.add" }));
    await waitFor(() => expect(service.addContact).toHaveBeenCalled());
    expect(service.addContact.mock.calls[0][2].invite).toBe(false);
  });

  it("invites, deactivates and removes a contact", async () => {
    const service = setup();
    await screen.findByText("Contact ada");
    fireEvent.click(row("Contact ada").getByRole("button", { name: /portal.contacts.invite_aria/ }));
    await waitFor(() => expect(service.inviteContact).toHaveBeenCalledWith("acme", "c1", "ada"));
    fireEvent.click(row("Contact ada").getByRole("button", { name: /portal.contacts.deactivate_aria/ }));
    await waitFor(() => expect(service.updateContact).toHaveBeenCalledWith("acme", "c1", "ada", { is_active: false }));
    expect(await screen.findByText("portal.contacts.deactivated")).toBeTruthy();
    fireEvent.click(row("Contact ada").getByRole("button", { name: /portal.contacts.remove_aria/ }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "confirm" }));
    await waitFor(() => expect(service.removeContact).toHaveBeenCalledWith("acme", "c1", "ada"));
    expect(await screen.findByText("portal.contacts.empty")).toBeTruthy();
  });
});
