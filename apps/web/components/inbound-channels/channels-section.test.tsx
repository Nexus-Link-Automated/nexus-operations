/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { InboundServiceError } from "@plane/services";
import { InboundChannelStore } from "@/store/inbound-channel.store";
import { fakeInboundService, makeChannel } from "./test-utils";

const mocks = vi.hoisted(() => ({ store: undefined as unknown, setToast: vi.fn() }));

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) => (params ? `${key} ${JSON.stringify(params)}` : key),
  }),
}));
vi.mock("@plane/blocks/toast", () => ({ setToast: mocks.setToast }));
vi.mock("@/hooks/store/use-inbound-channel", () => ({ useInboundChannel: () => mocks.store }));

// oxlint-disable-next-line import/first -- the module under test must load after the mocks
import { InboundChannelsSection } from "./channels-section";

function setup(overrides: Parameters<typeof fakeInboundService>[0] = {}, intakeEnabled = true) {
  const service = fakeInboundService(overrides);
  mocks.store = new InboundChannelStore({ service });
  const view = render(<InboundChannelsSection workspaceSlug="acme" projectId="p1" intakeEnabled={intakeEnabled} />);
  return { service, view };
}

const items = () => screen.queryAllByTestId("inbound-channel");
const button = (name: string) => screen.getByRole("button", { name });

describe("InboundChannelsSection", () => {
  beforeEach(() => vi.clearAllMocks());

  it("shows the empty state and the add buttons", async () => {
    setup();
    expect(await screen.findByText("intake_channels.empty")).toBeTruthy();
    expect(button("intake_channels.add.imap")).toBeTruthy();
    expect(button("intake_channels.add.webhook")).toBeTruthy();
    expect(button("intake_channels.add.form")).toBeTruthy();
  });

  it("lists channels with their status and the error of a failing one", async () => {
    setup({
      list: vi
        .fn()
        .mockResolvedValue([
          makeChannel("c1", { name: "Mailbox", status: "error", last_error: "LOGIN failed", consecutive_failures: 3 }),
          makeChannel("c2", { name: "Hook", kind: "webhook", webhook_path: "/api/v1/inbound/email/c2/" }),
          makeChannel("c3", { name: "Bugs", kind: "form", form_anchor: "abc" }),
        ]),
    });
    await waitFor(() => expect(items()).toHaveLength(3));
    const mailbox = within(items()[0]);
    expect(mailbox.getByText("intake_channels.status.error")).toBeTruthy();
    expect(mailbox.getByRole("alert").textContent).toContain("LOGIN failed");
    expect(within(items()[1]).getByText(/\/api\/v1\/inbound\/email\/c2\/$/)).toBeTruthy();
    expect(within(items()[2]).getByText(/\/forms\/abc$/)).toBeTruthy();
    // No secret is ever on the page: the API never sends one.
    expect(document.body.textContent).not.toContain("password");
  });

  it("renders nothing for someone who is not a project admin", async () => {
    const { view } = setup({ list: vi.fn().mockRejectedValue(new InboundServiceError(403, { error: "No." })) });
    await waitFor(() => expect(view.container.innerHTML).toBe(""));
  });

  it("says Intake must be on before channels can be added", async () => {
    setup({}, false);
    expect(await screen.findByText("intake_channels.intake_off")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "intake_channels.add.imap" })).toBeNull();
  });

  it("adds a webhook and shows its token once", async () => {
    const { service } = setup({
      create: vi.fn().mockResolvedValue({ ...makeChannel("c9", { kind: "webhook", name: "Hook" }), token: "inb_once" }),
    });
    fireEvent.click(await screen.findByRole("button", { name: "intake_channels.add.webhook" }));
    fireEvent.change(screen.getByLabelText("intake_channels.fields.name"), { target: { value: "Hook" } });
    fireEvent.click(button("intake_channels.dialog.save"));
    await waitFor(() => expect(service.create).toHaveBeenCalled());
    expect(service.create.mock.calls[0][2]).toMatchObject({ kind: "webhook", name: "Hook", webhook_format: "generic" });
    const dialog = await screen.findByTestId("token-dialog");
    expect(dialog.textContent).toContain("inb_once");
    fireEvent.click(button("intake_channels.token_dialog.done"));
    await waitFor(() => expect(screen.queryByTestId("token-dialog")).toBeNull());
    expect(document.body.textContent).not.toContain("inb_once");
  });

  it("shows field errors from the API in the dialog", async () => {
    setup({
      create: vi
        .fn()
        .mockRejectedValue(new InboundServiceError(400, { error: "Not valid.", errors: { imap_host: ["Bad host."] } })),
    });
    fireEvent.click(await screen.findByRole("button", { name: "intake_channels.add.imap" }));
    fireEvent.change(screen.getByLabelText("intake_channels.fields.name"), { target: { value: "Mailbox" } });
    fireEvent.click(button("intake_channels.dialog.save"));
    expect(await screen.findByText("Bad host.")).toBeTruthy();
    expect(mocks.setToast).toHaveBeenCalledWith(expect.objectContaining({ type: "error", message: "Not valid." }));
  });

  it("tests a mailbox and reports the answer", async () => {
    const { service } = setup({
      list: vi.fn().mockResolvedValue([makeChannel("c1")]),
      testConnection: vi.fn().mockResolvedValue({ ok: false, error: "LOGIN failed" }),
    });
    fireEvent.click(await screen.findByRole("button", { name: "intake_channels.actions.test" }));
    await waitFor(() => expect(service.testConnection).toHaveBeenCalledWith("acme", "p1", "c1"));
    await waitFor(() =>
      expect(mocks.setToast).toHaveBeenCalledWith(
        expect.objectContaining({ type: "error", title: "intake_channels.toasts.test_failed", message: "LOGIN failed" })
      )
    );
  });

  it("turns a channel off and removes one after confirming", async () => {
    const { service } = setup({
      list: vi.fn().mockResolvedValue([makeChannel("c1")]),
      update: vi.fn().mockResolvedValue(makeChannel("c1", { is_enabled: false })),
    });
    fireEvent.click(await screen.findByRole("button", { name: "intake_channels.actions.disable" }));
    await waitFor(() => expect(service.update).toHaveBeenCalledWith("acme", "p1", "c1", { is_enabled: false }));
    expect(await screen.findByText("intake_channels.status.disabled")).toBeTruthy();
    fireEvent.click(button("intake_channels.actions.remove"));
    fireEvent.click(await screen.findByRole("button", { name: "intake_channels.remove_dialog.confirm" }));
    await waitFor(() => expect(service.remove).toHaveBeenCalledWith("acme", "p1", "c1"));
    await waitFor(() => expect(items()).toHaveLength(0));
  });

  it("shows the recent mail of a channel", async () => {
    setup({
      list: vi.fn().mockResolvedValue([makeChannel("c1")]),
      messages: vi.fn().mockResolvedValue({
        results: [
          {
            id: "m1",
            channel_id: "c1",
            source: "email",
            message_id: "a@b",
            sender_email: "ann@acme.test",
            sender_name: "Ann",
            subject: "Printer on fire",
            result: "auto_reply",
            detail: "",
            attempts: 1,
            issue_id: null,
            comment_id: null,
            customer_id: null,
            customer_request_id: null,
            customer_match: "",
            created_at: "2026-12-10T10:00:00Z",
          },
        ],
        next_before: null,
      }),
    });
    fireEvent.click(await screen.findByRole("button", { name: "intake_channels.actions.messages" }));
    const log = await screen.findByTestId("inbound-messages");
    expect(log.textContent).toContain("Printer on fire");
    expect(log.textContent).toContain("intake_channels.results.auto_reply");
  });
});
