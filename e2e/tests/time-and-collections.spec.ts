/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

// Time logs on a work item, and page collections in the project Pages list (plane.nexus). Collections are
// workspace-level and shared by every test in the run, so the test finds its own uniquely named one; the page it
// files lives in a project of its own.

import { uniqueName, type PlaneApi, type WorkItem } from "../support/api";
import { expect, test } from "../support/fixtures";
import { storageStatePath } from "../support/seed";

interface WorkLog {
  id: string;
  duration: number;
  logged_on: string;
  description: string;
}

interface ProjectPage {
  id: string;
  name: string;
  collection_id: string | null;
}

function workLogsPath(api: PlaneApi, projectId: string, item: WorkItem): string {
  return api.workspacePath(`projects/${projectId}/work-items/${item.id}/worklogs/`);
}

test("work item Time panel: time typed as 1h 30m is logged, then changed to 2h", async ({ page, api, seed }) => {
  const item = await api.createWorkItem(uniqueName("Slow checkout"));
  const note = uniqueName("Profiling the payment call");

  await page.goto(`/${seed.workspace.slug}/browse/${seed.project.identifier}-${item.sequence_id}/`);
  const panel = page.getByTestId("work-item-time");
  await expect(panel.getByText("No time logged yet.")).toBeVisible();
  await panel.getByRole("button", { name: "Log time" }).click();
  const form = panel.getByRole("form", { name: "Log time" });
  // The day defaults to today, in the browser's time zone.
  const day = await form.getByLabel("Date").inputValue();
  expect(day).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  await form.getByLabel("Time spent").fill("1h 30m");
  await form.getByLabel("Note").fill(note);
  await form.getByRole("button", { name: "Log time" }).click();
  await expect(page.getByText("Time logged", { exact: true })).toBeVisible();
  await expect(panel.getByTestId("work-log")).toHaveCount(1);
  await expect(panel.getByTestId("work-item-time-total")).toHaveText("1h 30m logged");

  // It reached the API in minutes, for that day.
  const logs = await api.get<WorkLog[]>(workLogsPath(api, seed.project.id, item));
  expect(logs.map((log) => [log.duration, log.logged_on, log.description])).toEqual([[90, day, note]]);

  // An unreadable duration is refused in the form; a readable one replaces the log's time.
  await panel.getByRole("button", { name: "Edit the 1h 30m log" }).click();
  const edit = panel.getByRole("form", { name: "Edit time log" });
  await edit.getByLabel("Time spent").fill("an hour");
  await edit.getByRole("button", { name: "Save", exact: true }).click();
  await expect(edit.getByText("Enter a time such as 1h 30m, 90m or 1.5h.")).toBeVisible();
  await edit.getByLabel("Time spent").fill("2h");
  await edit.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Time log updated", { exact: true })).toBeVisible();
  await expect(panel.getByTestId("work-item-time-total")).toHaveText("2h logged");
  await expect
    .poll(async () => (await api.get<WorkLog[]>(workLogsPath(api, seed.project.id, item))).map((log) => log.duration))
    .toEqual([120]);
});

test("project Pages: a collection is created and a page is filed in it", async ({ page, api, seed }) => {
  const project = await api.createProject(uniqueName("Docs"));
  const doc = await api.post<ProjectPage>(api.workspacePath(`projects/${project.id}/pages/`), {
    name: uniqueName("Runbook"),
    description_html: "<p>e2e</p>",
  });
  const name = uniqueName("Specs");

  await page.goto(`/${seed.workspace.slug}/projects/${project.id}/pages`);
  await page.getByRole("button", { name: "Collections", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Collections" });
  const createForm = dialog.getByRole("form", { name: "New collection" });
  await createForm.getByLabel("Name").fill(name);
  await createForm.getByRole("button", { name: "Create", exact: true }).click();
  await expect(page.getByText(`Collection ${name} created`)).toBeVisible();
  await expect(dialog.getByTestId("collection-row").filter({ hasText: name })).toBeVisible();
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(dialog).toBeHidden();

  // The project has one page, so one collection picker: file the page from its row.
  await page.getByRole("button", { name: "Collection: No collection. Change it" }).click();
  await page.getByRole("menuitemradio", { name, exact: true }).click();
  await expect(page.getByText(`Page moved to ${name}`)).toBeVisible();
  await expect(page.getByRole("button", { name: `Collection: ${name}. Change it` })).toBeVisible();

  const collections = await api.get<{ id: string; name: string }[]>(api.workspacePath("collections/"));
  const collection = collections.find((candidate) => candidate.name === name);
  expect(collection, "the collection exists").toBeDefined();
  await expect
    .poll(
      async () =>
        (await api.get<ProjectPage>(api.workspacePath(`projects/${project.id}/pages/${doc.id}/`))).collection_id
    )
    .toBe(collection!.id);
});

test.describe("as a guest", () => {
  test.use({ storageState: storageStatePath("guest") });

  test("the Time and Pages panels of a work item are read only", async ({ page, api, seed }) => {
    // A project where guests see every work item, with the seeded guest as a guest.
    const project = await api.createProject(uniqueName("Guest view"), [{ id: seed.users.guest.id, role: 5 }]);
    await api.patch(api.workspacePath(`projects/${project.id}/`), { guest_view_all_features: true });
    const item = await api.createWorkItem(uniqueName("Visible to guests"), {}, project.id);
    await api.post(workLogsPath(api, project.id, item), { duration: 30 });

    await page.goto(`/${seed.workspace.slug}/browse/${project.identifier}-${item.sequence_id}/`);
    const panel = page.getByTestId("work-item-time");
    await expect(panel.getByTestId("work-log")).toHaveCount(1);
    await expect(panel.getByTestId("work-item-time-total")).toHaveText("30m logged");
    await expect(panel.getByRole("button", { name: "Log time" })).toHaveCount(0);
    await expect(panel.getByRole("button", { name: /^(Edit|Delete) the/ })).toHaveCount(0);
    const pages = page.getByTestId("work-item-pages");
    await expect(pages.getByText("No pages linked.")).toBeVisible();
    await expect(pages.getByRole("button", { name: "Link page" })).toHaveCount(0);
  });
});
