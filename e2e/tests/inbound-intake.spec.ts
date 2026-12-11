/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { request } from "@playwright/test";
import { uniqueName, type PlaneApi, type Project } from "../support/api";
import { expect, test } from "../support/fixtures";

// Intake channels (plane.inbound) in Project settings → Intake: an email webhook and a web form, each bringing what
// arrives into Intake. Each test makes its own project with Intake on, since channels are per project and the tests
// run in parallel. Mail goes straight to the inbound webhook (the stack has no IMAP server), and the form is
// submitted through its public API (the stack does not serve the space app, where the form's page lives).

const NOT_AUTHORIZED = "Oops! You are not authorized to view this page";

interface Channel {
  id: string;
  kind: "imap" | "webhook" | "form";
  name: string;
  has_token?: boolean;
  form_anchor?: string | null;
  form_fields?: { id: string; label: string; maps_to: string }[];
}

interface IntakeItem {
  issue: string;
  source: string;
  source_email: string | null;
  issue_detail: { id: string; name: string };
}

async function intakeProject(api: PlaneApi, name: string, members: { id: string; role: 5 | 15 | 20 }[] = []) {
  const project = await api.createProject(uniqueName(name), members);
  await api.patch(api.workspacePath(`projects/${project.id}/`), { intake_view: true });
  return project;
}

const channelsPath = (api: PlaneApi, project: Project) => api.workspacePath(`projects/${project.id}/inbound-channels/`);

const settingsUrl = (slug: string, project: Project) => `/${slug}/settings/projects/${project.id}/features/intake`;

async function intakeItems(api: PlaneApi, project: Project): Promise<IntakeItem[]> {
  const page = await api.get<{ results: IntakeItem[] }>(api.workspacePath(`projects/${project.id}/intake-issues/`));
  return page.results;
}

/** What an email provider does: posts the message to the channel's address, the token in the last segment. */
async function sendEmail(baseURL: string, channelId: string, token: string, body: Record<string, unknown>) {
  const anonymous = await request.newContext({ baseURL });
  const response = await anonymous.post(`/api/v1/inbound/email/${channelId}/${token}/`, { data: body });
  const answer = {
    status: response.status(),
    ...((await response.json()) as { result?: string; work_item_id?: string | null }),
  };
  await anonymous.dispose();
  return answer;
}

test("an email webhook added in settings turns mail into an intake item, and a reply into a comment", async ({
  page,
  api,
  seed,
  baseURL,
}) => {
  const project = await intakeProject(api, "Inbound mail");
  await page.goto(settingsUrl(seed.workspace.slug, project));
  const section = page.getByTestId("inbound-channels");
  await expect(section.getByText("No channels yet.")).toBeVisible();

  await section.getByRole("button", { name: "Add email webhook" }).click();
  const addDialog = page.getByRole("dialog", { name: "Add an email webhook" });
  const name = uniqueName("Support webhook");
  await addDialog.getByLabel("Name", { exact: true }).fill(name);
  await addDialog.getByRole("button", { name: "Save", exact: true }).click();

  // The token is shown once: the recommended address, the path form, then the token itself.
  const tokenDialog = page.getByRole("dialog", { name: `Webhook token for ${name}` });
  await expect(tokenDialog.getByText("The token is shown only once", { exact: false })).toBeVisible();
  const addresses = tokenDialog.getByTestId("token-dialog").locator("code");
  await expect(addresses).toHaveCount(3);
  const token = (await addresses.last().textContent()) ?? "";
  expect(token).toMatch(/^inb_/);
  await expect(addresses.first()).toContainText(`//inbound:${token}@`);
  await tokenDialog.getByRole("button", { name: "Done" }).click();
  await expect(tokenDialog).toBeHidden();

  const row = section.getByTestId("inbound-channel").filter({ hasText: name });
  await expect(row).toContainText("Not used yet");
  await expect(row.locator("code")).toHaveText(/\/api\/v1\/inbound\/email\/[0-9a-f-]+\/$/);
  // Stored with a token, which is never sent back.
  const [stored] = await api.get<Channel[]>(channelsPath(api, project));
  expect(stored).toMatchObject({ name, kind: "webhook", has_token: true });
  expect(JSON.stringify(stored)).not.toContain(token);

  const subject = uniqueName("Printer is on fire");
  const messageId = `<${subject.replace(/\W/g, "")}@acme.example>`;
  const first = await sendEmail(baseURL!, stored.id, token, {
    from: { email: "ann@acme.example", name: "Ann" },
    subject,
    text: "It started smoking this morning.",
    message_id: messageId,
  });
  expect(first).toMatchObject({ status: 200, result: "created" });
  const workItemId = first.work_item_id!;
  const reply = await sendEmail(baseURL!, stored.id, token, {
    from: "ann@acme.example",
    subject: `Re: ${subject}`,
    text: "Now the fire alarm is going off.",
    in_reply_to: messageId,
  });
  expect(reply).toMatchObject({ status: 200, result: "commented", work_item_id: workItemId });

  const items = await intakeItems(api, project);
  expect(items).toHaveLength(1);
  expect(items[0]).toMatchObject({ issue: workItemId, source: "EMAIL", source_email: "ann@acme.example" });
  expect(items[0].issue_detail.name).toBe(subject);

  // In Intake, the item says its sender is not verified, in the list and on the item.
  await page.goto(`/${seed.workspace.slug}/projects/${project.id}/intake?currentTab=open&inboxIssueId=${workItemId}`);
  const listItem = page.locator(`#inbox-issue-list-item-${workItemId}`);
  await expect(listItem).toContainText(subject);
  await expect(listItem.getByTestId("unverified-sender")).toContainText("Unverified sender");
  await expect(page.getByTestId("unverified-sender").filter({ hasText: "From ann@acme.example" })).toBeVisible();
});

test("a web form built in settings takes a public submission into Intake", async ({ page, api, seed, baseURL }) => {
  const project = await intakeProject(api, "Inbound form");
  await page.goto(settingsUrl(seed.workspace.slug, project));
  await page.getByTestId("inbound-channels").getByRole("button", { name: "Add web form" }).click();

  const dialog = page.getByRole("dialog", { name: "Add a web form" });
  const name = uniqueName("Bug reports");
  await dialog.getByLabel("Name", { exact: true }).fill(name);
  // A new form starts with a subject, an email and details; the first field's label is changed.
  const rows = dialog.getByTestId("form-field-row");
  await expect(rows).toHaveCount(3);
  await rows.first().getByLabel("Label", { exact: true }).fill("What happened?");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Channel added")).toBeVisible();
  await expect(dialog).toBeHidden();

  const [form] = await api.get<Channel[]>(channelsPath(api, project));
  expect(form).toMatchObject({ name, kind: "form" });
  expect(form.form_fields?.map((field) => field.maps_to)).toEqual(["title", "email", "description"]);
  expect(form.form_fields?.[0].label).toBe("What happened?");
  const row = page.getByTestId("inbound-channel").filter({ hasText: name });
  await expect(row.locator("code")).toHaveText(new RegExp(`/forms/${form.form_anchor}$`));

  // Submitted as the public page does; refused as too fast until the form's minimum fill time has passed.
  const anonymous = await request.newContext({ baseURL: baseURL! });
  const shown = (await (await anonymous.get(`/api/public/inbound-forms/${form.form_anchor}/`)).json()) as {
    token: string;
  };
  const subject = uniqueName("Export fails");
  const answers: Record<string, string> = {
    title: subject,
    email: "ann@acme.example",
    description: "The CSV export times out.",
  };
  const values = Object.fromEntries((form.form_fields ?? []).map((field) => [field.id, answers[field.maps_to] ?? ""]));
  await expect
    .poll(
      async () =>
        (
          await anonymous.post(`/api/public/inbound-forms/${form.form_anchor}/submit/`, {
            data: { token: shown.token, values },
          })
        ).status(),
      { intervals: [1000], timeout: 15_000 }
    )
    .toBe(200);
  await anonymous.dispose();

  const items = await intakeItems(api, project);
  expect(items).toHaveLength(1);
  expect(items[0]).toMatchObject({ source: "FORMS", source_email: "ann@acme.example" });
  expect(items[0].issue_detail.name).toBe(subject);
});

test("project members get no intake channels, in the page or the API", async ({ pageAs, apiAs, api, seed }) => {
  const project = await intakeProject(api, "Inbound member", [{ id: seed.users.member.id, role: 15 }]);
  await api.post(channelsPath(api, project), { kind: "webhook", name: uniqueName("Hook") });

  const page = await pageAs("member");
  await page.goto(settingsUrl(seed.workspace.slug, project));
  await expect(page.getByText(NOT_AUTHORIZED)).toBeVisible();
  await expect(page.getByTestId("inbound-channels")).toHaveCount(0);

  const member = await apiAs("member");
  expect((await member.context.get(channelsPath(member, project))).status()).toBe(403);
});
