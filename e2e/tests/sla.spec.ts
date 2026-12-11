/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { uniqueName, type PlaneApi, type Project } from "../support/api";
import { expect, test } from "../support/fixtures";
import { storageStatePath, type SeedData } from "../support/seed";

// SLA policies (plane.sla) in workspace settings -> SLA policies, and the SLA panel on a work item linked to a
// customer request. Policies are workspace-wide and the first enabled one that matches applies, so every policy this
// file makes is limited to a project of its own (match.project_ids) and is deleted at the end. A request's timer is
// made by the stack's Celery worker after the request is saved, so it is polled for.

interface Policy {
  id: string;
  name: string;
  enabled: boolean;
  first_response_minutes: number | null;
  resolution_minutes: number | null;
  match: { priorities?: string[]; project_ids?: string[] };
}

interface Timer {
  id: string;
  policy_name: string;
}

function settingsUrl(seed: SeedData): string {
  return `/${seed.workspace.slug}/settings/sla-policies`;
}

function policyPath(api: PlaneApi, id = ""): string {
  return api.workspacePath(`sla-policies/${id ? `${id}/` : ""}`);
}

function createPolicy(api: PlaneApi, project: Project, name: string): Promise<Policy> {
  return api.post<Policy>(policyPath(api), {
    name,
    first_response_minutes: 60,
    resolution_minutes: 480,
    match: { project_ids: [project.id] },
  });
}

test("a policy is created in the form, listed, switched off and deleted", async ({ page, api, seed }) => {
  const project = await api.createProject(uniqueName("SLA form"));
  const name = uniqueName("Gold");

  await page.goto(`/${seed.workspace.slug}/settings`);
  await page.getByRole("link", { name: "SLA policies" }).click();
  await expect(page).toHaveURL(/\/settings\/sla-policies\/?$/);
  await expect(page.getByRole("tab", { name: "Report" })).toBeVisible();

  await page.getByRole("button", { name: "New policy" }).click();
  const dialog = page.getByRole("dialog", { name: "New SLA policy" });
  await expect(dialog).toBeVisible();
  // Nothing is sent without a name.
  await dialog.getByRole("button", { name: "Create policy" }).click();
  await expect(dialog.getByText("Give the policy a name.")).toBeVisible();

  await dialog.getByLabel("Name", { exact: true }).fill(name);
  await dialog.getByRole("checkbox", { name: "Urgent", exact: true }).check();
  // Limited to this test's project, so it cannot take requests of specs running in parallel.
  await dialog.getByRole("checkbox", { name: project.name, exact: true }).check();
  await dialog.getByRole("button", { name: "Create policy" }).click();
  await expect(page.getByText("Policy created")).toBeVisible();
  await expect(dialog).toBeHidden();

  const row = page.getByTestId("sla-policy").filter({ hasText: name });
  await expect(row).toContainText("Urgent · 1 project");
  await expect(row).toContainText("24/7");
  const policies = await api.get<Policy[]>(policyPath(api));
  const saved = policies.find((policy) => policy.name === name);
  expect(saved).toMatchObject({
    enabled: true,
    first_response_minutes: 60,
    resolution_minutes: 480,
    match: { priorities: ["urgent"], project_ids: [project.id] },
  });

  await row.getByRole("switch", { name: `Policy ${name} on` }).click();
  await expect.poll(async () => (await api.get<Policy>(policyPath(api, saved!.id))).enabled).toBe(false);
  await expect(row).toContainText("Off");

  await row.getByRole("button", { name: "Delete" }).click();
  await page
    .getByRole("dialog", { name: `Delete ${name}?` })
    .getByRole("button", { name: "Delete policy" })
    .click();
  await expect(page.getByText("Policy deleted")).toBeVisible();
  await expect(page.getByTestId("sla-policy").filter({ hasText: name })).toHaveCount(0);
});

test("a work item linked to a customer request shows its SLA timer", async ({ page, api, seed }) => {
  const project = await api.createProject(uniqueName("SLA panel"));
  const policy = await createPolicy(api, project, uniqueName("Panel policy"));
  try {
    const item = await api.createWorkItem(uniqueName("Login broken"), { priority: "high" }, project.id);
    const customer = await api.post<{ id: string; name: string }>(api.workspacePath("customers/"), {
      name: uniqueName("ACME"),
    });
    const customerRequest = await api.post<{ id: string; name: string }>(
      api.workspacePath(`customers/${customer.id}/requests/`),
      { name: uniqueName("Export fails"), work_item_ids: [item.id] }
    );
    // The worker makes the timer once the request is committed.
    await expect
      .poll(
        async () =>
          (await api.get<Timer[]>(api.workspacePath(`projects/${project.id}/work-items/${item.id}/sla/`))).map(
            (timer) => timer.policy_name
          ),
        { timeout: 45_000 }
      )
      .toEqual([policy.name]);

    await page.goto(`/${seed.workspace.slug}/browse/${project.identifier}-${item.sequence_id}/`);
    const panel = page.getByRole("region", { name: "SLA", exact: true });
    await expect(panel).toBeVisible();
    await expect(panel.getByTestId("sla-timer")).toHaveCount(1);
    // Workspace admins see whose request it is.
    await expect(panel).toContainText(`${policy.name} · ${customer.name} · ${customerRequest.name}`);
    await expect(panel.getByTestId("sla-clock-first_response")).toContainText(/^First response · .+ left$/);
    await expect(panel.getByTestId("sla-clock-first_response")).toHaveAttribute("data-status", "running");
    await expect(panel.getByTestId("sla-clock-resolution")).toContainText(/^Resolution · .+ left$/);
  } finally {
    await api.delete(policyPath(api, policy.id));
  }
});

test.describe("as a workspace member", () => {
  test.use({ storageState: storageStatePath("member") });

  test("sees the policies read-only and no report", async ({ page, api, seed }) => {
    const project = await api.createProject(uniqueName("SLA member"));
    const policy = await createPolicy(api, project, uniqueName("Member view"));
    try {
      await page.goto(settingsUrl(seed));
      const row = page.getByTestId("sla-policy").filter({ hasText: policy.name });
      await expect(row).toBeVisible();
      await expect(row.getByRole("switch", { name: `Policy ${policy.name} on` })).toBeDisabled();
      await expect(row.getByRole("button", { name: "Edit" })).toHaveCount(0);
      await expect(row.getByRole("button", { name: "Delete" })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "New policy" })).toHaveCount(0);
      await expect(page.getByRole("tab", { name: "Report" })).toHaveCount(0);
    } finally {
      await api.delete(policyPath(api, policy.id));
    }
  });
});
