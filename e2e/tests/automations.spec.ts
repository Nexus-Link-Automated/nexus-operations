/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { uniqueName, type PlaneApi } from "../support/api";
import { expect, test } from "../support/fixtures";
import { storageStatePath, type SeedData } from "../support/seed";

// Automation rules (plane.automation) in project settings -> Automations. Each test makes its own project, because
// rules are per project and the tests run in parallel. A manual run is executed by the stack's Celery worker, so its
// result is polled for.

interface Rule {
  id: string;
  name: string;
  enabled: boolean;
  trigger_type: string;
  actions: { type: string; config: Record<string, unknown> }[];
}

interface Run {
  id: string;
  status: string;
}

function rulesPath(api: PlaneApi, projectId: string, path = ""): string {
  return api.workspacePath(`projects/${projectId}/automations/${path}`);
}

function settingsUrl(seed: SeedData, projectId: string): string {
  return `/${seed.workspace.slug}/settings/projects/${projectId}/automations`;
}

test("a rule is built in the builder, listed, and switched off", async ({ page, api, seed }) => {
  const project = await api.createProject(uniqueName("Automations builder"));
  const name = uniqueName("Escalate");

  await page.goto(`/${seed.workspace.slug}/settings/projects/${project.id}`);
  await page.getByRole("link", { name: "Automations" }).click();
  await expect(page).toHaveURL(new RegExp(`/settings/projects/${project.id}/automations/?$`));
  // The built-in automations stay, above the rules.
  await expect(page.getByText("Auto-archive closed work items")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Automation rules", exact: true })).toBeVisible();
  await expect(page.getByText("No automation rules yet")).toBeVisible();

  await page.getByRole("button", { name: "New rule" }).click();
  const dialog = page.getByRole("dialog", { name: "New automation rule" });
  await expect(dialog).toBeVisible();

  // Nothing is sent while the name and the actions are missing.
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog.getByText("Give the rule a name.")).toBeVisible();
  await expect(dialog.getByText("Add at least one action.")).toBeVisible();

  await dialog.getByLabel("Name", { exact: true }).fill(name);
  await dialog.getByRole("combobox", { name: "Trigger", exact: true }).click();
  await page.getByRole("option", { name: "Work item created", exact: true }).click();
  await dialog.getByRole("combobox", { name: "Add action", exact: true }).click();
  await page.getByRole("option", { name: "Set priority", exact: true }).click();
  const action = dialog.getByTestId("action-row");
  await expect(action).toHaveCount(1);
  await action.getByRole("combobox", { name: "Priority", exact: true }).click();
  await page.getByRole("option", { name: "Urgent", exact: true }).click();

  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Rule created")).toBeVisible();
  await expect(dialog).toBeHidden();

  const row = page.getByTestId("automation-rule").filter({ hasText: name });
  await expect(row).toContainText("Work item created · 1 action");
  const toggle = row.getByRole("switch", { name: `Rule ${name} on` });
  await expect(toggle).toBeChecked();

  const rules = await api.get<{ results: Rule[] }>(rulesPath(api, project.id));
  const saved = rules.results.find((rule) => rule.name === name);
  expect(saved).toMatchObject({
    enabled: true,
    trigger_type: "work_item_created",
    actions: [{ type: "set_priority", config: { priority: "urgent" } }],
  });

  await toggle.click();
  await expect.poll(async () => (await api.get<Rule>(rulesPath(api, project.id, `${saved!.id}/`))).enabled).toBe(false);
});

test("a rule run by hand is executed by the worker and shows in the history", async ({ page, api, seed }) => {
  const project = await api.createProject(uniqueName("Automations run"));
  const item = await api.createWorkItem(uniqueName("Crash on save"), { priority: "low" }, project.id);
  const rule = await api.post<Rule>(rulesPath(api, project.id), {
    name: uniqueName("By hand"),
    trigger_type: "manual",
    actions: [{ type: "set_priority", config: { priority: "high" } }],
  });

  await page.goto(settingsUrl(seed, project.id));
  const row = page.getByTestId("automation-rule").filter({ hasText: rule.name });
  await row.getByRole("button", { name: "Run", exact: true }).click();

  const runDialog = page.getByRole("dialog", { name: `Run ${rule.name} now` });
  const confirm = runDialog.getByRole("button", { name: "Run", exact: true });
  // Setting a priority needs a work item, so Run waits for its key.
  await expect(confirm).toBeDisabled();
  await runDialog.getByLabel("Work item (key such as APP-12)").fill(`${project.identifier}-${item.sequence_id}`);
  await confirm.click();
  await expect(page.getByText("Run queued")).toBeVisible();

  const history = page.getByRole("dialog", { name: `Runs of ${rule.name}` });
  await expect(history).toBeVisible();
  await expect
    .poll(
      async () =>
        (await api.get<{ results: Run[] }>(rulesPath(api, project.id, `${rule.id}/runs/`))).results[0]?.status,
      { timeout: 45_000 }
    )
    .toBe("succeeded");
  await history.getByRole("button", { name: "Refresh" }).click();
  await history.getByRole("button", { name: /Succeeded/ }).click();
  const detail = history.getByTestId("run-detail");
  await expect(detail).toContainText("Run by hand");
  await expect(detail).toContainText("Set priority");
  await expect(detail).toContainText("Done");

  const after = await api.get<{ priority: string }>(api.workspacePath(`projects/${project.id}/work-items/${item.id}/`));
  expect(after.priority).toBe("high");
});

test.describe("as a project member", () => {
  test.use({ storageState: storageStatePath("member") });

  test("sees the rules but cannot create, edit or switch them", async ({ page, api, apiAs, seed }) => {
    const project = await api.createProject(uniqueName("Automations member"), [{ id: seed.users.member.id, role: 15 }]);
    const rule = await api.post<Rule>(rulesPath(api, project.id), {
      name: uniqueName("Visible"),
      trigger_type: "manual",
      actions: [{ type: "set_priority", config: { priority: "medium" } }],
    });

    await page.goto(`/${seed.workspace.slug}/settings/projects/${project.id}`);
    await page.getByRole("link", { name: "Automations" }).click();
    const row = page.getByTestId("automation-rule").filter({ hasText: rule.name });
    await expect(row).toBeVisible();
    await expect(row.getByRole("button", { name: "History" })).toBeVisible();
    await expect(row.getByRole("switch", { name: `Rule ${rule.name} on` })).toBeDisabled();
    await expect(page.getByRole("button", { name: "New rule" })).toHaveCount(0);
    await expect(row.getByRole("button", { name: "Edit" })).toHaveCount(0);
    await expect(row.getByRole("button", { name: "Delete" })).toHaveCount(0);
    // The built-in auto-archive / auto-close stay for project admins.
    await expect(page.getByText("Auto-archive closed work items")).toHaveCount(0);

    // Hiding the controls is not the guard: the API refuses the change too.
    const member = await apiAs("member");
    const refused = await member.context.patch(rulesPath(member, project.id, `${rule.id}/`), {
      data: { enabled: false },
    });
    expect(refused.status()).toBe(403);
  });
});
