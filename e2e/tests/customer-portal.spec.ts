/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { uniqueName, type PlaneApi, type WorkItem } from "../support/api";
import { expect, test } from "../support/fixtures";

// The customer portal, staff side in the web app (plane.portal): workspace portal settings, a customer's Portal tab
// and "Reply to customer" on a work item. The portal itself is in the space app and signs contacts in with an
// emailed link; the e2e stack has neither the space app nor mail, so that side is covered by the API tests only.
//
// The workspace portal is one switch per workspace, shared by every test: each test turns it on through the API
// and none turns it off (or clicks its switch, which could turn it off for a test running in parallel).

interface Customer {
  id: string;
  name: string;
}

interface CustomerRequest {
  id: string;
  name: string;
}

interface PortalSettings {
  enabled: boolean;
  display_name: string;
  portal_url: string | null;
}

interface CustomerPortal {
  enabled: boolean;
  workspace_enabled: boolean;
  contacts: { email: string; name: string; is_active: boolean }[];
}

interface WorkItemPortal {
  can_reply: boolean;
  comments: { comment_id: string; customer_request_id: string; source: "portal" | "staff" }[];
}

const NOT_AUTHORIZED = "Oops! You are not authorized to view this page";

function portalOn(api: PlaneApi): Promise<PortalSettings> {
  return api.patch<PortalSettings>(api.workspacePath("portal-settings/"), { enabled: true });
}

function createCustomer(api: PlaneApi, prefix: string): Promise<Customer> {
  // upsert=false: refuse a name that exists instead of updating that customer.
  return api.post<Customer>(api.workspacePath("customers/?upsert=false"), { name: uniqueName(prefix) });
}

test("an admin brands the portal and gives a customer's contact access", async ({ page, api, seed }) => {
  await portalOn(api);
  await page.goto(`/${seed.workspace.slug}/settings/customer-portal`);
  await expect(page.getByRole("heading", { name: "Customer portal" })).toBeVisible();
  await expect(page.getByRole("switch", { name: "Customer portal" })).toBeChecked();
  await expect(page.getByText("Portal address:")).toBeVisible();

  const portalName = uniqueName("Acme Help");
  const branding = page.getByRole("form", { name: "Branding and requests" });
  await branding.getByRole("textbox", { name: "Portal name" }).fill(portalName);
  await branding.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Portal settings saved.")).toBeVisible();
  await expect
    .poll(async () => (await api.get<PortalSettings>(api.workspacePath("portal-settings/"))).display_name)
    .toBe(portalName);

  // The customer's Portal tab: turn it on for this customer and add a contact.
  const customer = await createCustomer(api, "Portal customer");
  await page.goto(`/${seed.workspace.slug}/customers/${customer.id}`);
  await page.getByRole("tab", { name: "Portal" }).click();
  await expect(page.getByText("No contacts yet.", { exact: false })).toBeVisible();
  const access = page.getByRole("switch", { name: "Portal access for this customer" });
  await expect(access).not.toBeChecked();
  await access.click();
  await expect(page.getByText("Portal turned on for this customer.")).toBeVisible();
  await expect(access).toBeChecked();

  const email = `${uniqueName("bob").replace(/\W/g, "").toLowerCase()}@e2e.example.com`;
  const addContact = page.getByRole("form", { name: "Add a contact" });
  await addContact.getByRole("textbox", { name: "Email" }).fill(email);
  await addContact.getByRole("textbox", { name: "Name", exact: true }).fill("Bob Contact");
  await addContact.getByRole("button", { name: "Add contact" }).click();
  await expect(page.getByText("Contact added.")).toBeVisible();
  const row = page.getByRole("row").filter({ hasText: email });
  await expect(row).toContainText("Bob Contact");
  await expect(row).toContainText("Active");
  await expect(row).toContainText("Never");

  const stored = await api.get<CustomerPortal>(api.workspacePath(`customers/${customer.id}/portal/`));
  expect(stored).toMatchObject({ enabled: true, workspace_enabled: true });
  expect(stored.contacts).toEqual([expect.objectContaining({ email, name: "Bob Contact", is_active: true })]);
});

test("a member replies to the customer from the work item's comment box", async ({ pageAs, api, apiAs, seed }) => {
  await portalOn(api);
  const customer = await createCustomer(api, "Reply customer");
  await api.patch(api.workspacePath(`customers/${customer.id}/portal/`), { enabled: true });
  const item: WorkItem = await api.createWorkItem(uniqueName("Export fails"));
  const customerRequest = await api.post<CustomerRequest>(api.workspacePath(`customers/${customer.id}/requests/`), {
    name: uniqueName("CSV export fails"),
    work_item_ids: [item.id],
  });

  const page = await pageAs("member");
  await page.goto(`/${seed.workspace.slug}/browse/${seed.project.identifier}-${item.sequence_id}/`);
  const reply = page.getByRole("checkbox", {
    name: `Reply to customer (${customer.name}: ${customerRequest.name})`,
  });
  await expect(reply).toBeVisible();
  await reply.check();
  await expect(page.getByText("The customer's contacts will see this comment and get an email.")).toBeVisible();

  const text = uniqueName("We found the cause");
  const editor = page.locator(`#editor-container-add_comment_${item.id} .ProseMirror`);
  await editor.click();
  await editor.pressSequentially(text);
  await page.getByRole("button", { name: "Comment", exact: true }).click();
  await expect(page.locator(".ProseMirror", { hasText: text }).first()).toBeVisible();
  await expect(page.getByText(`Shared with the customer (${customerRequest.name})`)).toBeVisible();
  // The choice was for that one comment: the next one is internal again.
  await expect(reply).not.toBeChecked();

  const member = await apiAs("member");
  await expect
    .poll(async () => {
      const portal = await member.get<WorkItemPortal>(member.projectPath(`work-items/${item.id}/portal/`));
      return portal.comments.map((row) => ({ request: row.customer_request_id, source: row.source }));
    })
    .toEqual([{ request: customerRequest.id, source: "staff" }]);
});

test("a member cannot open the workspace portal settings", async ({ pageAs, seed }) => {
  const page = await pageAs("member");
  await page.goto(`/${seed.workspace.slug}/settings/customer-portal`);
  await expect(page.getByText(NOT_AUTHORIZED)).toBeVisible();
  await expect(page.getByRole("switch", { name: "Customer portal" })).toHaveCount(0);
});
