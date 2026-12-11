/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { uniqueName } from "../support/api";
import { expect, test } from "../support/fixtures";

// Nexus Messages: needs the chat gateway (proxied at /chat) for the live part. Socket events only
// signal a change and the page then refetches over REST, so the second user seeing the message
// without a reload proves the gateway path works end to end.
test("a channel is created, a message is sent, and another member receives it live", async ({ page, pageAs, seed }) => {
  const channelName = uniqueName("e2e").replace(/\s+/g, "-").toLowerCase();
  const text = uniqueName("Hello from the admin");

  await page.goto(`/${seed.workspace.slug}/messages`);
  const sidebar = page.getByRole("navigation", { name: "Messages" });
  await sidebar.getByRole("button", { name: "Create a channel" }).click();

  const dialog = page.getByRole("dialog", { name: "Create a channel" });
  await dialog.getByLabel("Name").fill(channelName);
  await dialog.getByRole("button", { name: "Create channel" }).click();
  await expect(dialog).toBeHidden();

  const channelPath = new RegExp(`/${seed.workspace.slug}/messages/([0-9a-f-]{36})/?$`);
  await expect(page).toHaveURL(channelPath);
  const channelUrl = new URL(page.url()).pathname;
  const channelId = channelPath.exec(channelUrl)![1]!;
  await expect(page.getByRole("heading", { level: 1, name: channelName })).toBeVisible();
  await expect(sidebar.getByRole("link", { name: channelName })).toBeVisible();

  // The member opens the public channel and joins it before the message is sent. Every chat event
  // the gateway pushes to the member's page is recorded, to tell a live update from a refetch.
  const memberPage = await pageAs("member");
  const memberEvents: ChatEvent[] = [];
  memberPage.on("websocket", (socket) => {
    if (!new URL(socket.url()).pathname.startsWith("/chat/")) return;
    socket.on("framereceived", ({ payload }) => {
      const frame = parseFrame(payload);
      if (frame?.type === "event" && frame.event) memberEvents.push(frame.event);
    });
  });
  await memberPage.goto(channelUrl);
  await expect(memberPage.getByText(`You're viewing #${channelName}`)).toBeVisible();
  await memberPage.getByRole("button", { name: "Join", exact: true }).click();
  const memberComposer = memberPage.locator(`#chat-composer-${channelId} [contenteditable="true"]`);
  await expect(memberComposer).toBeVisible();

  const composer = page.locator(`#chat-composer-${channelId} [contenteditable="true"]`);
  await composer.click();
  await composer.pressSequentially(text);
  await composer.press("Enter");

  const adminLog = page.getByRole("log", { name: "Messages" });
  await expect(
    adminLog.getByRole("article", { name: new RegExp(`^${seed.users.admin.display_name} at `) })
  ).toContainText(text);

  // No reload: it arrives through the chat gateway's WebSocket. The socket's own reconnects also
  // refetch, so check the gateway really pushed the event and not only that the text showed up.
  const memberLog = memberPage.getByRole("log", { name: "Messages" });
  await expect(memberLog.getByText(text)).toBeVisible();
  expect(
    memberEvents.some((event) => event.type === "message.created" && event.channel_id === channelId),
    "the member's page got message.created from the chat gateway"
  ).toBe(true);
});

interface ChatEvent {
  type?: string;
  channel_id?: string;
}

function parseFrame(payload: string | Buffer): { type?: string; event?: ChatEvent } | undefined {
  try {
    return JSON.parse(String(payload)) as { type?: string; event?: ChatEvent };
  } catch {
    return undefined;
  }
}
