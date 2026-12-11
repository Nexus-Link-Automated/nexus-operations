/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { uniqueName } from "../support/api";
import { expect, test } from "../support/fixtures";

// Coding jobs (plane.coding). Each test makes its own project, because the settings are per project
// and the tests run in parallel. No GitHub or machine is involved: a job created through the API
// stays queued until a machine asks for work.

test("project settings: the Coding jobs page renders and saves", async ({ page, api, seed }) => {
  const project = await api.createProject(uniqueName("Coding settings"));
  const repoUrl = "https://github.com/example/e2e-settings";

  await page.goto(`/${seed.workspace.slug}/settings/projects/${project.id}`);
  await page.getByRole("link", { name: "Coding jobs" }).click();
  await expect(page).toHaveURL(new RegExp(`/settings/projects/${project.id}/coding-jobs/?$`));
  await expect(page.getByRole("heading", { name: "Coding jobs" }).first()).toBeVisible();
  await expect(page.getByText("Coding jobs are off for this project.")).toBeVisible();

  await page.getByRole("switch", { name: "Coding jobs" }).click();
  await page.getByLabel("Repository URL").fill(repoUrl);
  await expect(page.getByLabel("Default branch")).toHaveValue("main");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Coding settings saved")).toBeVisible();

  await page.reload();
  await expect(page.getByLabel("Repository URL")).toHaveValue(repoUrl);
  await expect(page.getByRole("switch", { name: "Coding jobs" })).toBeChecked();
  await expect(page.getByText("Coding jobs are off for this project.")).toBeHidden();

  const saved = await api.get<{ enabled: boolean; repo_url: string }>(
    api.workspacePath(`projects/${project.id}/coding-settings/`)
  );
  expect(saved).toMatchObject({ enabled: true, repo_url: repoUrl });
});

test("work item: the Coding job menu opens the start dialog", async ({ page, api, seed }) => {
  const project = await api.createProject(uniqueName("Coding menu"));
  await api.configureCodingJobs(project.id);
  const item = await api.createWorkItem(uniqueName("Crash on save"), {}, project.id);

  await page.goto(`/${seed.workspace.slug}/browse/${project.identifier}-${item.sequence_id}/`);
  await page.getByRole("button", { name: "Coding job", exact: true }).click();
  await page.getByRole("menuitem", { name: "Fix bug" }).click();

  const dialog = page.getByRole("dialog", { name: "Fix bug" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText("A coding agent tries to fix this bug")).toBeVisible();
  await expect(dialog.getByText("Agent", { exact: true })).toBeVisible();
  await expect(dialog.getByText("Machine", { exact: true })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Start job" })).toBeEnabled();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
});

test("work item: the jobs panel shows a job created through the API", async ({ page, api, seed }) => {
  const project = await api.createProject(uniqueName("Coding panel"));
  await api.configureCodingJobs(project.id);
  const item = await api.createWorkItem(uniqueName("Flaky export"), {}, project.id);
  const job = await api.startCodingJob(project.id, item.id);
  expect(job.status).toBe("queued");

  await page.goto(`/${seed.workspace.slug}/browse/${project.identifier}-${item.sequence_id}/`);
  const panel = page.getByRole("region", { name: "Coding jobs" });
  await expect(panel).toBeVisible();
  const row = panel.getByTestId("coding-job");
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("Fix bug · Codex");
  await expect(row).toContainText("Queued");
  await expect(row).toContainText(`Started by ${seed.users.admin.display_name}`);
  await expect(row).toContainText("Waiting for a machine");
});
