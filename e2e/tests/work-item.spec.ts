/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { uniqueName, type WorkItem } from "../support/api";
import { expect, test } from "../support/fixtures";

test("a work item is created, edited, commented on and deleted", async ({ page, api, seed }) => {
  const name = uniqueName("Checkout button does nothing");
  const renamed = `${name} on Safari`;
  const comment = uniqueName("Reproduced on the staging build");

  // Create, from the project's work item list.
  await page.goto(`/${seed.workspace.slug}/projects/${seed.project.id}/issues`);
  await page.getByRole("button", { name: "Add work item" }).click();
  const createDialog = page.getByRole("dialog", { name: "Create new work item" });
  await createDialog.locator("#name").fill(name);
  await createDialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Work item created successfully")).toBeVisible();
  await expect(createDialog).toBeHidden();

  // Open its full page from the list row.
  const row = page.locator('a[id^="issue-"]', { hasText: name });
  await expect(row).toBeVisible();
  const workItemId = (await row.getAttribute("id"))!.replace(/^issue-/, "");
  await page.goto((await row.getAttribute("href"))!);

  // Title: saved after a short debounce.
  const title = page.locator("#title-input");
  await expect(title).toHaveValue(name);
  await title.fill(renamed);
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();

  // State.
  const stateSelect = page.getByTestId("work-item-state-select");
  await expect(stateSelect).toContainText("Backlog");
  await stateSelect.click();
  await page.getByRole("option", { name: "In Progress" }).click();
  await expect(stateSelect).toContainText("In Progress");

  // Both changes reached the API, not only the page's store.
  const states = await api.get<{ results: { id: string; name: string }[] }>(api.projectPath("states/"));
  const inProgress = states.results.find((state) => state.name === "In Progress");
  expect(inProgress, "the seeded project has an In Progress state").toBeDefined();
  await expect
    .poll(async () => {
      const item = await api.get<WorkItem>(api.projectPath(`work-items/${workItemId}/`));
      return { name: item.name, state: item.state };
    })
    .toEqual({ name: renamed, state: inProgress!.id });

  // Comment.
  const editor = page.locator(`#editor-container-add_comment_${workItemId} .ProseMirror`);
  await editor.click();
  await editor.pressSequentially(comment);
  await page.getByRole("button", { name: "Comment", exact: true }).click();
  await expect(page.getByText("Comment created successfully")).toBeVisible();
  await expect(page.locator(".ProseMirror", { hasText: comment }).first()).toBeVisible();
  await expect
    .poll(async () => {
      const comments = await api.get<{ results: { comment_html: string }[] }>(
        api.projectPath(`work-items/${workItemId}/comments/`)
      );
      return comments.results.some((saved) => saved.comment_html.includes(comment));
    })
    .toBe(true);

  // Delete, from the header's Options menu (each comment in the activity has its own, later in the page).
  await page.getByRole("button", { name: "Options" }).first().click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  const confirm = page.getByRole("alertdialog", { name: "Delete Work item" });
  await confirm.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page.getByText("Work item deleted successfully")).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/projects/${seed.project.id}/issues`));

  const gone = await api.context.get(api.projectPath(`work-items/${workItemId}/`));
  expect(gone.status()).toBe(404);
});
