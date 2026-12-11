/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { Page } from "@playwright/test";
import { uniqueName, type PlaneApi } from "../support/api";
import { expect, test } from "../support/fixtures";
import { storageStatePath } from "../support/seed";

// The workspace Dashboard (plane.dashboards). A layout is per person, so only the admin's test below changes the
// admin's layout; it starts by saving the layout it needs and ends by resetting it to the default.

interface LayoutItem {
  id: string;
  widget: string;
  size: "S" | "M" | "L";
  params: Record<string, unknown>;
}

interface Layout {
  widgets: LayoutItem[];
  is_default: boolean;
}

const layoutPath = (api: PlaneApi) => api.workspacePath("dashboard/layout/");

/** PUT replaces the caller's whole layout. */
async function saveLayout(api: PlaneApi, widgets: LayoutItem[]): Promise<void> {
  const response = await api.context.put(layoutPath(api), { data: { widgets } });
  expect(response.ok(), `PUT layout answered ${response.status()}: ${await response.text()}`).toBeTruthy();
}

/** A work item created straight into the project's completed state (Plane sets completed_at on save). */
async function completedItem(api: PlaneApi, projectId: string, name: string): Promise<void> {
  const states = await api.get<{ results: { id: string; group: string }[] }>(
    api.workspacePath(`projects/${projectId}/states/`)
  );
  const done = states.results.find((state) => state.group === "completed");
  expect(done, "the project has a completed state").toBeDefined();
  await api.createWorkItem(name, { state: done!.id }, projectId);
}

const widget = (page: Page, key: string) => page.locator(`[data-testid="dashboard-widget"][data-widget="${key}"]`);

test("the dashboard counts completed work items, and its layout is edited, saved and reset", async ({
  page,
  api,
  seed,
}) => {
  const project = await api.createProject(uniqueName("Dashboard"));
  await completedItem(api, project.id, uniqueName("Shipped"));
  await completedItem(api, project.id, uniqueName("Shipped too"));
  await saveLayout(api, [
    { id: "throughput", widget: "throughput", size: "L", params: { range: "4w", project_ids: [project.id] } },
  ]);

  await page.goto(`/${seed.workspace.slug}/`);
  await page.getByRole("link", { name: "Dashboard", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/${seed.workspace.slug}/dashboard/?$`));

  const cards = page.getByTestId("dashboard-widget");
  await expect(cards).toHaveCount(1);
  const throughput = widget(page, "throughput");
  await expect(throughput.getByRole("heading", { name: "Throughput" })).toBeVisible();
  await expect(throughput.getByRole("combobox", { name: "Project", exact: true })).toHaveValue(project.id);
  await expect(throughput.getByRole("combobox", { name: "Range" })).toHaveValue("4w");

  // The table view: one column for the project, both items in this week, nothing in the weeks before.
  await throughput.getByRole("button", { name: "Show as table" }).click();
  const table = throughput.getByRole("table");
  await expect(table.getByRole("columnheader", { name: project.name })).toBeVisible();
  await expect(table.getByRole("cell", { name: "2", exact: true })).toHaveCount(1);

  // Add a widget; the layout is saved for this person.
  await page.getByRole("button", { name: "Add widget" }).click();
  await page.getByRole("menuitem", { name: "Work aging" }).click();
  await expect(cards).toHaveCount(2);
  await expect(cards.nth(1)).toHaveAttribute("data-widget", "work_aging");
  await expect
    .poll(async () => (await api.get<Layout>(layoutPath(api))).widgets.map((item) => item.widget))
    .toEqual(["throughput", "work_aging"]);

  // Reset asks first, then brings back the six default widgets.
  await page.getByRole("button", { name: "Reset layout" }).click();
  const confirm = page.getByRole("alertdialog", { name: "Reset layout" });
  await confirm.getByRole("button", { name: "Reset layout" }).click();
  await expect(cards).toHaveCount(6);
  await expect(page.getByRole("button", { name: "Reset layout" })).toHaveCount(0);
  expect((await api.get<Layout>(layoutPath(api))).is_default).toBe(true);
});

test.describe("as a guest", () => {
  test.use({ storageState: storageStatePath("guest") });

  test("a guest has no dashboard: the page sends them home and the API refuses them", async ({ page, seed, apiAs }) => {
    await page.goto(`/${seed.workspace.slug}/dashboard`);
    await expect(page).toHaveURL(new RegExp(`/${seed.workspace.slug}/?$`));
    await expect(page.getByRole("link", { name: "Dashboard", exact: true })).toHaveCount(0);

    const guest = await apiAs("guest");
    const response = await guest.context.get(guest.workspacePath("dashboard/widgets/"));
    expect(response.status()).toBe(403);
  });
});
