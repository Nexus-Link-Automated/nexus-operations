/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { uniqueName } from "../support/api";
import { expect, test } from "../support/fixtures";

// Crockford base32 without I, L, O and U, in four groups of four (plane/coding/machines.py).
const JOIN_CODE = /[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}/;

test("profile settings: Machines renders, and adding a machine shows a join code", async ({ page }) => {
  const name = uniqueName("Work laptop");

  await page.goto("/settings/profile/machines");
  await expect(page.getByRole("heading", { name: "Machines" }).first()).toBeVisible();
  await page.getByRole("button", { name: "Add machine" }).click();

  const addDialog = page.getByRole("dialog", { name: "Add machine" });
  await addDialog.getByLabel("Name").fill(name);
  await addDialog.getByRole("button", { name: "Add machine" }).click();

  const connect = page.getByRole("dialog", { name: `Connect ${name}` });
  await expect(connect).toBeVisible();
  const joinCommand = connect.locator("code", { hasText: "nexus-machine join" });
  await expect(joinCommand).toHaveText(new RegExp(`^nexus-machine join \\S+ ${JOIN_CODE.source}$`));
  await expect(connect.getByText("systemctl --user enable --now nexus-machine")).toBeVisible();
  await connect.getByRole("button", { name: "Done" }).click();
  await expect(connect).toBeHidden();

  const machine = page.getByRole("list", { name: "Machines" }).getByTestId("coding-machine").filter({ hasText: name });
  await expect(machine).toContainText("Waiting to join");
});
