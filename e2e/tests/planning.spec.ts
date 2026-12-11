/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

// Releases and initiatives (plane.nexus): the workspace Releases and Initiatives screens. Both are workspace-level
// and shared by every test in the run, so each test finds its own uniquely named row (search box, then link) and
// never relies on the list being empty.

import type { Page } from "@playwright/test";
import { uniqueName, type PlaneApi, type WorkItem } from "../support/api";
import { expect, test } from "../support/fixtures";
import { storageStatePath } from "../support/seed";

interface Release {
  id: string;
  name: string;
}

function linkWorkItems(
  api: PlaneApi,
  kind: "releases" | "initiatives",
  id: string,
  items: WorkItem[]
): Promise<unknown> {
  return api.post(api.workspacePath(`${kind}/${id}/work-items/`), { work_item_ids: items.map((item) => item.id) });
}

/** The id at the end of a detail page's URL. */
async function idFromUrl(page: Page, kind: "releases" | "initiatives"): Promise<string> {
  const pattern = new RegExp(`/${kind}/([0-9a-f-]{36})/?$`);
  await expect(page).toHaveURL(pattern);
  return pattern.exec(new URL(page.url()).pathname)![1];
}

test("releases: a release is created and its changelog generated from its work items", async ({ page, api, seed }) => {
  const name = uniqueName("Spring release");

  await page.goto(`/${seed.workspace.slug}/releases`);
  await page.getByRole("button", { name: "New release" }).first().click();
  const dialog = page.getByRole("dialog", { name: "New release" });
  await dialog.getByLabel("Name").fill(name);
  await dialog.getByRole("button", { name: "Create", exact: true }).click();
  await expect(page.getByText("Release created.")).toBeVisible();
  await expect(dialog).toBeHidden();

  await page.getByLabel("Search by name or version").fill(name);
  await page.getByRole("link", { name, exact: true }).click();
  await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
  const releaseId = await idFromUrl(page, "releases");

  // A work item linked through the API; the changelog is drafted from it.
  const item = await api.createWorkItem(uniqueName("Dark mode"));
  await linkWorkItems(api, "releases", releaseId, [item]);
  await page.reload();
  const key = `${seed.project.identifier}-${item.sequence_id}`;
  await expect(page.getByRole("region", { name: "Work items" }).getByText(item.name)).toBeVisible();
  const changelog = page.getByRole("region", { name: "Changelog" });
  await expect(changelog.getByText("No changelog yet. Write one, or generate it from the work items.")).toBeVisible();
  await changelog.getByRole("button", { name: "Generate from work items" }).click();
  await expect(page.getByText("Changelog generated from 1 work item.")).toBeVisible();
  await expect(changelog.getByText(`${key} ${item.name}`)).toBeVisible();

  const saved = await api.get<{ changelog: { description_html: string } }>(
    api.workspacePath(`releases/${releaseId}/changelog/`)
  );
  expect(saved.changelog.description_html).toContain(`${key} ${item.name}`);
});

test("initiatives: an initiative is created, shows its work items' progress and takes a project", async ({
  page,
  api,
  seed,
}) => {
  const name = uniqueName("Grow revenue");

  await page.goto(`/${seed.workspace.slug}/initiatives`);
  await page.getByRole("button", { name: "New initiative" }).first().click();
  const dialog = page.getByRole("dialog", { name: "New initiative" });
  await dialog.getByLabel("Name").fill(name);
  await dialog.getByRole("button", { name: "Create", exact: true }).click();
  await expect(page.getByText("Initiative created.")).toBeVisible();
  await expect(dialog).toBeHidden();

  await page.getByLabel("Search initiatives").fill(name);
  await page.getByRole("link", { name, exact: true }).click();
  await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
  const initiativeId = await idFromUrl(page, "initiatives");

  // A work item linked through the API counts towards the progress (Backlog: nothing done yet).
  const item = await api.createWorkItem(uniqueName("Pricing page"));
  await linkWorkItems(api, "initiatives", initiativeId, [item]);
  await page.reload();
  await expect(page.getByRole("region", { name: "Work items" }).getByText(item.name)).toBeVisible();
  await expect(page.getByRole("region", { name: "Progress" }).getByText("0% done (0 of 1)")).toBeVisible();

  // Add the seeded project from the Projects section.
  const projects = page.getByRole("region", { name: "Projects" });
  await projects.getByRole("combobox", { name: "Add a project" }).click();
  await page.getByRole("option", { name: seed.project.name, exact: true }).click();
  await expect(page.getByText("Project added.")).toBeVisible();
  await expect(projects.getByTestId("initiative-project")).toContainText(seed.project.name);

  const linked = await api.get<{ results: { id: string }[] }>(
    api.workspacePath(`initiatives/${initiativeId}/projects/`)
  );
  expect(linked.results.map((project) => project.id)).toEqual([seed.project.id]);
});

test.describe("as a guest", () => {
  test.use({ storageState: storageStatePath("guest") });

  test("releases are read only", async ({ page, api, seed }) => {
    const release = await api.post<Release>(api.workspacePath("releases/"), { name: uniqueName("Read-only release") });

    await page.goto(`/${seed.workspace.slug}/releases/${release.id}`);
    await expect(page.getByRole("heading", { name: release.name, exact: true })).toBeVisible();
    await expect(page.getByRole("region", { name: "Changelog" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Generate from work items" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Edit", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Delete", exact: true })).toHaveCount(0);

    await page.goto(`/${seed.workspace.slug}/releases`);
    await expect(page.getByLabel("Search by name or version")).toBeVisible();
    await expect(page.getByRole("button", { name: "New release" })).toHaveCount(0);
  });
});
