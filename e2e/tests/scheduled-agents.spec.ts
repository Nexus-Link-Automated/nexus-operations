/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { uniqueName, type PlaneApi } from "../support/api";
import { expect, test } from "../support/fixtures";
import { storageStatePath, type SeedData } from "../support/seed";

// Scheduled agents: the "Run an agent" automation action and its recipes in project settings -> Automations
// (plane.automation). Each test makes its own project; the agent is the one e2e/seed/seed.py adds to the instance's
// registry. The stack has no agent bridge (AGENT_BRIDGE_INTERNAL_URL is empty), so a run of an agent rule fails with
// "not configured"; the full flow with a bridge is covered by the API tests.

interface Rule {
  id: string;
  name: string;
  trigger_type: string;
  trigger_config: Record<string, unknown>;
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

/** A manual rule whose one action runs `agent` and answers in a DM to the rule's owner (the creator). */
function createAgentRule(api: PlaneApi, projectId: string, agent: SeedData["agent"]): Promise<Rule> {
  return api.post<Rule>(rulesPath(api, projectId), {
    name: uniqueName("Agent rule"),
    trigger_type: "manual",
    actions: [
      {
        type: "run_agent_task",
        config: {
          agent_id: agent.id,
          prompt: "Summarise {{project.name}}",
          permission_level: "read_only",
          output: "owner_dm",
        },
      },
    ],
  });
}

test("a rule started from the weekly status recipe is completed and saved", async ({ page, api, seed }) => {
  const project = await api.createProject(uniqueName("Agents recipe"));
  const agent = seed.agent;

  await page.goto(settingsUrl(seed, project.id));
  await page.getByRole("button", { name: "New rule" }).click();
  const dialog = page.getByRole("dialog", { name: "New automation rule" });
  await expect(dialog.getByRole("heading", { name: "Start from a recipe" })).toBeVisible();

  await dialog.getByRole("combobox", { name: "Recipe", exact: true }).click();
  await expect(page.getByRole("option", { name: "Morning intake triage" })).toBeVisible();
  await page.getByRole("option", { name: "Weekly project status" }).click();

  // The recipe fills the name, the schedule and the agent action; the agent is left to choose.
  await expect(dialog.getByLabel("Name", { exact: true })).toHaveValue("Weekly project status");
  await expect(dialog.getByLabel("Cron expression")).toHaveValue("0 9 * * 1");
  await expect(dialog.getByTestId("recipe-description")).toContainText("Choose the agent and the channel");
  const form = dialog.getByTestId("agent-task-form");
  await expect(form.getByLabel("Prompt")).toHaveValue(/weekly status of the project \{\{project\.name\}\}/);

  await form.getByRole("combobox", { name: "Agent", exact: true }).click();
  await page.getByRole("option", { name: agent.name, exact: true }).click();
  // Answering in the owner's DM needs no channel: the channel picker goes away.
  await form.getByRole("combobox", { name: "Post the answer", exact: true }).click();
  await page.getByRole("option", { name: "In a DM to the rule's owner" }).click();
  await expect(form.getByRole("combobox", { name: "Channel", exact: true })).toHaveCount(0);
  await expect(form.getByTestId("agent-task-visibility")).toHaveText(
    "Only the rule's owner reads the answer, in a DM from the Automation bot."
  );

  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Rule created")).toBeVisible();
  const row = page.getByTestId("automation-rule").filter({ hasText: "Weekly project status" });
  await expect(row).toContainText(`On a schedule · 1 action · Runs as ${seed.users.admin.display_name}`);

  const rules = await api.get<{ results: Rule[] }>(rulesPath(api, project.id));
  expect(rules.results).toHaveLength(1);
  expect(rules.results[0]).toMatchObject({
    name: "Weekly project status",
    trigger_type: "schedule",
    trigger_config: { cron: "0 9 * * 1" },
    actions: [
      {
        type: "run_agent_task",
        config: { agent_id: agent.id, permission_level: "read_only", output: "owner_dm", max_minutes: 10 },
      },
    ],
  });
  expect(rules.results[0].actions[0].config).not.toHaveProperty("channel_id");
});

test("a run without an agent bridge fails, and the history says why", async ({ page, api, seed }) => {
  const project = await api.createProject(uniqueName("Agents run"));
  const agent = seed.agent;
  const rule = await createAgentRule(api, project.id, agent);

  const run = await api.post<Run>(rulesPath(api, project.id, `${rule.id}/run/`), {});
  await expect
    .poll(async () => (await api.get<Run>(rulesPath(api, project.id, `${rule.id}/runs/${run.id}/`))).status, {
      timeout: 45_000,
    })
    .toBe("failed");

  await page.goto(settingsUrl(seed, project.id));
  const row = page.getByTestId("automation-rule").filter({ hasText: rule.name });
  await row.getByRole("button", { name: "History" }).click();
  const history = page.getByRole("dialog", { name: `Runs of ${rule.name}` });
  await history.getByRole("button", { name: /Failed/ }).click();
  const detail = history.getByTestId("run-detail");
  await expect(detail).toContainText("Run an agent");
  await expect(detail).toContainText("agent bridge is not configured");
});

test.describe("as a project member", () => {
  test.use({ storageState: storageStatePath("member") });

  test("sees an agent rule but may only test it", async ({ page, api, seed }) => {
    const project = await api.createProject(uniqueName("Agents member"), [{ id: seed.users.member.id, role: 15 }]);
    const agent = seed.agent;
    const rule = await createAgentRule(api, project.id, agent);

    await page.goto(settingsUrl(seed, project.id));
    const row = page.getByTestId("automation-rule").filter({ hasText: rule.name });
    // The agent works with its owner's rights, so only the owner and admins run it by hand.
    const testButton = row.getByRole("button", { name: "Test", exact: true });
    await expect(testButton).toBeVisible();
    await expect(row.getByRole("button", { name: "Run", exact: true })).toHaveCount(0);
    await expect(row.getByRole("button", { name: "Edit" })).toHaveCount(0);

    await testButton.click();
    const dialog = page.getByRole("dialog", { name: `Test ${rule.name}` });
    await expect(dialog.getByTestId("run-not-allowed")).toContainText(
      "Only admins or the rule's owner can run a rule that starts a coding job or an agent"
    );
    await expect(dialog.getByRole("button", { name: "Test (dry run)" })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Run", exact: true })).toHaveCount(0);
  });
});
