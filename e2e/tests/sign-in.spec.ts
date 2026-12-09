/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { expect, test } from "../support/fixtures";

// The only spec that signs in through the UI; the others reuse tests/auth.setup.ts's cookies.
test.use({ storageState: { cookies: [], origins: [] } });

test("signs in with email and password and lands in the workspace", async ({ page, seed }) => {
  const { email, password } = seed.users.member;

  await page.goto("/");
  await page.locator("#email").fill(email);
  await page.getByRole("button", { name: "Continue" }).click();

  await page.locator("#password").fill(password);
  // SMTP is not configured in the e2e stack, so the password step submits straight away.
  await page.getByRole("button", { name: "Go to workspace" }).click();

  await expect(page).toHaveURL(new RegExp(`/${seed.workspace.slug}/?`));
  await expect(page.getByRole("link", { name: "Messages" }).first()).toBeVisible();
});

test("a wrong password is refused", async ({ page, seed }) => {
  await page.goto("/");
  await page.locator("#email").fill(seed.users.member.email);
  await page.getByRole("button", { name: "Continue" }).click();
  await page.locator("#password").fill("not-the-password");
  await page.getByRole("button", { name: "Go to workspace" }).click();

  await expect(page.locator("#password")).toBeVisible();
  await expect(page).not.toHaveURL(new RegExp(`/${seed.workspace.slug}/`));
});
