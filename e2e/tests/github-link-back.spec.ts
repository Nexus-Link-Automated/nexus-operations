/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { uniqueName } from "../support/api";
import { expect, test } from "../support/fixtures";

// GitHub link-back (plane.coding.linkback) in Project settings → Coding jobs. Each test makes its own project, because
// the settings are per project and the tests run in parallel. The stack has no GitHub App and no webhook secret, so
// only the settings and the webhook status box are covered here; deliveries are covered by the API's own tests.

interface LinkBackSettings {
  retry_on_ci_failure: boolean;
  ci_retry_limit: number;
  follow_up_on_review: boolean;
  follow_up_limit: number;
}

/** A repository no other test uses, so the status box's latest delivery is this project's own. */
const uniqueRepo = () => `https://github.com/example/${uniqueName("repo").replace(/\W+/g, "-")}`;

test("an admin turns on CI retries and review follow-ups, and sees the webhook status", async ({ page, api, seed }) => {
  const project = await api.createProject(uniqueName("Link-back"));
  await api.configureCodingJobs(project.id, uniqueRepo());

  await page.goto(`/${seed.workspace.slug}/settings/projects/${project.id}/coding-jobs`);
  const section = page.getByTestId("coding-link-back-settings");
  await expect(section.getByRole("heading", { name: "GitHub link-back" })).toBeVisible();
  // No done column chosen: a merged pull request moves the item to the project's first completed state.
  await expect(section.getByText(/Now: .+ \(the first completed state\)/)).toBeVisible();

  // The limits show once a follow-up is on.
  await expect(section.getByText("CI retries per pull request")).toBeHidden();
  await section.getByRole("switch", { name: "Fix failed checks" }).click();
  await expect(section.getByText("CI retries per pull request")).toBeVisible();
  await section.getByRole("switch", { name: "Follow up on reviews" }).click();
  await expect(section.getByText("Follow-up jobs per pull request")).toBeVisible();
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Coding settings saved")).toBeVisible();

  await page.reload();
  await expect(section.getByRole("switch", { name: "Fix failed checks" })).toBeChecked();
  await expect(section.getByRole("switch", { name: "Follow up on reviews" })).toBeChecked();
  const saved = await api.get<LinkBackSettings>(api.workspacePath(`projects/${project.id}/coding-settings/`));
  expect(saved).toMatchObject({
    retry_on_ci_failure: true,
    follow_up_on_review: true,
    ci_retry_limit: 1,
    follow_up_limit: 3,
  });

  // Project admins see where GitHub must send its deliveries, and that none has come yet.
  const status = page.getByRole("region", { name: "GitHub webhook" });
  await expect(status.getByRole("heading", { name: "GitHub webhook" })).toBeVisible();
  await expect(status.locator("code")).toHaveText(/\/api\/v1\/github\/webhook\/$/);
  await expect(status.getByText(/^Events: .*pull_request_review/)).toBeVisible();
  await expect(status.getByText("None yet.")).toHaveCount(2);
});

test("a project member reads the link-back settings but cannot change them or see the webhook", async ({
  pageAs,
  api,
  seed,
}) => {
  const project = await api.createProject(uniqueName("Link-back member"), [{ id: seed.users.member.id, role: 15 }]);
  await api.configureCodingJobs(project.id, uniqueRepo());

  const page = await pageAs("member");
  await page.goto(`/${seed.workspace.slug}/settings/projects/${project.id}/coding-jobs`);
  const section = page.getByTestId("coding-link-back-settings");
  await expect(section.getByRole("heading", { name: "GitHub link-back" })).toBeVisible();
  await expect(page.getByText("Only project admins can change these settings.")).toBeVisible();
  await expect(section.getByRole("switch", { name: "Fix failed checks" })).toBeDisabled();
  await expect(section.getByRole("switch", { name: "Sync GitHub issues" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Save changes" })).toHaveCount(0);
  await expect(page.getByTestId("coding-github-status")).toHaveCount(0);
});
