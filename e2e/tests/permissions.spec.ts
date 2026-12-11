/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { expect, test } from "../support/fixtures";
import { storageStatePath } from "../support/seed";

// The seeded guest is a guest (role 5) of the workspace and of the seeded project.
test.use({ storageState: storageStatePath("guest") });

const NOT_AUTHORIZED = "Oops! You are not authorized to view this page";

test("a guest cannot open admin-only workspace settings", async ({ page, seed }) => {
  for (const path of ["settings/members", "settings/coding-machines", "settings/webhooks"]) {
    // oxlint-disable-next-line no-await-in-loop -- one page, visited in turn
    await page.goto(`/${seed.workspace.slug}/${path}`);
    // oxlint-disable-next-line no-await-in-loop
    await expect(page.getByText(NOT_AUTHORIZED), path).toBeVisible();
  }
});

test("a guest cannot open member-only project settings", async ({ page, seed }) => {
  await page.goto(`/${seed.workspace.slug}/settings/projects/${seed.project.id}/coding-jobs`);
  await expect(page.getByText(NOT_AUTHORIZED)).toBeVisible();
  await expect(page.getByRole("button", { name: "Save changes" })).toHaveCount(0);

  // The project's own settings sidebar offers a guest General and Members only.
  await page.goto(`/${seed.workspace.slug}/settings/projects/${seed.project.id}`);
  await expect(page.getByRole("link", { name: "Members" }).first()).toBeVisible();
  await expect(page.getByRole("link", { name: "Coding jobs" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "States" })).toHaveCount(0);
});

test("a guest gets no machines and cannot create channels", async ({ page, seed }) => {
  await page.goto("/settings/profile/machines");
  await expect(page.getByText("Machines are not available to guests.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Add machine" })).toHaveCount(0);

  await page.goto(`/${seed.workspace.slug}/messages`);
  const sidebar = page.getByRole("navigation", { name: "Messages" });
  await expect(sidebar.getByRole("heading", { name: "Channels" })).toBeVisible();
  await expect(sidebar.getByRole("button", { name: "Create a channel" })).toHaveCount(0);
});
