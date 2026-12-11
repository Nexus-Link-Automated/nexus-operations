/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { request } from "@playwright/test";
import { uniqueName, type PlaneApi } from "../support/api";
import { expect, test } from "../support/fixtures";

// Usage tracking and monthly caps (plane.usage). A job's usage arrives the way nexus-machine sends it: the member
// adds a machine through the API, joins it with its code, approves it, takes the job in a heartbeat and posts the
// result with `usage`. The machine and the job are the member's, because a machine takes every queued job of its
// owner: an admin's machine would take the queued jobs other specs leave behind.
// Caps are workspace-wide and shared by every spec, so the cap test only caps the guest (who cannot start coding
// jobs) with a limit nobody reaches, and removes it again.

const NOT_AUTHORIZED = "Oops! You are not authorized to view this page";

interface Cap {
  id: string;
  scope: string;
  member: string | null;
  max_tokens: number | null;
  max_coding_jobs: number | null;
}

/** An approved machine of the caller, as the owner's own flow makes one: add, join with the code, approve. */
async function approvedMachine(api: PlaneApi, baseURL: string): Promise<string> {
  const machine = await api.post<{ id: string; join_code: string }>(api.workspacePath("coding-machines/"), {
    name: uniqueName("E2E box"),
  });
  const anonymous = await request.newContext({ baseURL, extraHTTPHeaders: { Accept: "application/json" } });
  const joined = await anonymous.post("/api/v1/coding-machines/join/", {
    data: { code: machine.join_code, hostname: "e2e-box", os: "linux x64", version: "1.6.0" },
  });
  expect(joined.status(), await joined.text()).toBe(201);
  const { key } = (await joined.json()) as { key: string };
  await anonymous.dispose();
  await api.post(api.workspacePath(`coding-machines/${machine.id}/approve/`), {});
  return key;
}

/** A heartbeat body: one free slot and a signed-in Codex, running `running`. */
const heartbeat = (running: string[]) => ({
  hostname: "e2e-box",
  os: "linux x64",
  version: "1.6.0",
  capabilities: {
    agents: [{ id: "codex", installed: true, signed_in: true, version: "0.166.0" }],
    toolchains: [],
    docker: { available: true, version: "28.1.1" },
    slots: { total: 1, free: 1 },
  },
  running,
});

async function removeCapsFor(api: PlaneApi, memberId: string): Promise<void> {
  const caps = await api.get<Cap[]>(api.workspacePath("usage/caps/"));
  for (const cap of caps.filter((entry) => entry.member === memberId)) {
    // oxlint-disable-next-line no-await-in-loop -- one cap at a time
    await api.delete(api.workspacePath(`usage/caps/${cap.id}/`));
  }
}

test("a job's usage, sent with its result, shows on the job and in Settings → Usage", async ({
  page,
  api,
  apiAs,
  seed,
  baseURL,
}) => {
  const project = await api.createProject(uniqueName("Usage"), [{ id: seed.users.member.id, role: 15 }]);
  await api.configureCodingJobs(project.id);
  const item = await api.createWorkItem(uniqueName("Slow search"), {}, project.id);
  const member = await apiAs("member");
  const key = await approvedMachine(member, baseURL!);
  const job = await member.startCodingJob(project.id, item.id);
  // A model no price exists for, so the cost is a dash whatever else the run has priced.
  const model = `e2e-${uniqueName("model").replace(/\W+/g, "-")}`;

  const machine = await request.newContext({
    baseURL: baseURL!,
    extraHTTPHeaders: { Accept: "application/json", Authorization: `Bearer ${key}` },
  });
  const handout = await machine.post("/api/v1/coding-machines/heartbeat/", { data: heartbeat([]) });
  expect(handout.status(), await handout.text()).toBe(200);
  expect(((await handout.json()) as { jobs: { id: string }[] }).jobs.map((order) => order.id)).toContain(job.id);
  const running = await machine.post("/api/v1/coding-machines/heartbeat/", { data: heartbeat([job.id]) });
  expect(running.status(), await running.text()).toBe(200);
  const result = await machine.post(`/api/v1/coding-machines/jobs/${job.id}/result/`, {
    data: {
      result: { outcome: "could_not_fix", attempted: "Read the search code.", reason: "Needs an index decision." },
      usage: {
        model,
        input_tokens: 2_000_000,
        output_tokens: 500_000,
        cached_read_tokens: 1_000_000,
        cached_write_tokens: 0,
        duration_ms: 93_000,
        turns: 1,
      },
    },
  });
  expect(result.status(), await result.text()).toBe(200);
  await machine.dispose();

  const usage = await member.get<{ tracked: boolean; tokens: number; model: string; cost_usd: number | null }>(
    member.workspacePath(`projects/${project.id}/work-items/${item.id}/coding-jobs/${job.id}/usage/`)
  );
  expect(usage).toMatchObject({ tracked: true, tokens: 2_500_000, model, cost_usd: null });

  // Workspace admins see every job's usage on the job panel; the model has no price, so the cost is a dash.
  await page.goto(`/${seed.workspace.slug}/browse/${project.identifier}-${item.sequence_id}/`);
  const row = page.getByRole("region", { name: "Coding jobs" }).getByTestId("coding-job");
  await expect(row.getByTestId("coding-job-usage")).toHaveText("Usage: 2.5M tokens · – · 1m 33s");

  await page.goto(`/${seed.workspace.slug}/settings/usage`);
  await expect(page.getByRole("heading", { name: "Usage", exact: true }).first()).toBeVisible();
  await expect(page.getByTestId("usage-totals")).toBeVisible();
  // Grouped by person this month: the member who started the job has a row (keyed by their id).
  await expect(page.locator(`[data-testid="usage-row"][data-key="${seed.users.member.id}"]`)).toBeVisible();
  await expect(page.getByTestId("usage-notes")).toContainText("no price for its model");
});

test("an admin sets and removes a member's monthly cap in Settings → Usage", async ({ page, api, seed }) => {
  const guest = seed.users.guest;
  await removeCapsFor(api, guest.id);
  try {
    await page.goto(`/${seed.workspace.slug}/settings/usage`);
    const caps = page.getByTestId("usage-caps");
    await expect(caps.getByRole("heading", { name: "Monthly caps" })).toBeVisible();
    await caps.getByRole("combobox", { name: "Applies to" }).click();
    await page.getByRole("option", { name: guest.display_name, exact: true }).click();
    await caps.getByLabel("Max coding jobs a month").fill("500");
    await caps.getByRole("button", { name: "Save cap" }).click();
    await expect(page.getByText("Cap saved")).toBeVisible();

    const cap = caps.getByTestId("usage-cap").filter({ hasText: guest.display_name });
    await expect(cap).toContainText("500 coding jobs");
    const stored = (await api.get<Cap[]>(api.workspacePath("usage/caps/"))).find((entry) => entry.member === guest.id);
    expect(stored).toMatchObject({ scope: "member", max_coding_jobs: 500, max_tokens: null });

    await caps.getByRole("button", { name: `Remove: ${guest.display_name}` }).click();
    await expect(page.getByText("Cap removed")).toBeVisible();
    await expect(cap).toHaveCount(0);
    const left = await api.get<Cap[]>(api.workspacePath("usage/caps/"));
    expect(left.some((entry) => entry.member === guest.id)).toBe(false);
  } finally {
    await removeCapsFor(api, guest.id);
  }
});

test("a member sees only their own usage", async ({ pageAs, apiAs, seed }) => {
  const member = await apiAs("member");
  const summary = await member.context.get(member.workspacePath("usage/summary/"));
  expect(summary.status()).toBe(403);

  const page = await pageAs("member");
  await page.goto(`/${seed.workspace.slug}/settings/usage`);
  await expect(page.getByText(NOT_AUTHORIZED)).toBeVisible();
  await expect(page.getByTestId("usage-caps")).toHaveCount(0);

  await page.goto(`/${seed.workspace.slug}/profile/${seed.users.member.id}/usage`);
  await expect(page.getByRole("heading", { name: "My usage" })).toBeVisible();
  await expect(page.getByTestId("my-usage").getByTestId("usage-totals")).toBeVisible();
});
