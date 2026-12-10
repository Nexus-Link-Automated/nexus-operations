/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { InboundServiceError } from "@plane/services";
import type { TFormField } from "@plane/types";
import { InboundChannelStore } from "@/store/inbound-channel.store";
import { newField } from "./helpers";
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
    // A form has no connection health to show, only whether it is on.
    expect(within(items()[2]).queryByText(/intake_channels.status/)).toBeNull();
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
    // The basic-auth address is offered first, the path form as the fallback.
    expect(within(dialog).getByTestId("token-basic-url").textContent).toMatch(
      /\/\/inbound:inb_once@[^ ]*\/api\/v1\/inbound\/email\/c9\//
    );
    expect(dialog.textContent).toMatch(/\/api\/v1\/inbound\/email\/c9\/inb_once\//);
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

  it("asks before making a new webhook token, then shows it once", async () => {
    const hook = makeChannel("c2", { name: "Hook", kind: "webhook", webhook_path: "/api/v1/inbound/email/c2/" });
    const { service } = setup({
      list: vi.fn().mockResolvedValue([hook]),
      rotate: vi.fn().mockResolvedValue({ ...hook, token: "inb_new" }),
    });
    fireEvent.click(await screen.findByRole("button", { name: "intake_channels.actions.rotate_webhook" }));
    // The old token stops working at once: nothing happens until it is confirmed.
    expect(await screen.findByText("intake_channels.rotate_dialog.description_webhook")).toBeTruthy();
    expect(service.rotate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "intake_channels.rotate_dialog.confirm" }));
    await waitFor(() => expect(service.rotate).toHaveBeenCalledWith("acme", "p1", "c2"));
    expect((await screen.findByTestId("token-dialog")).textContent).toContain("inb_new");
  });

  it("can cancel a new form address", async () => {
    const { service } = setup({
      list: vi.fn().mockResolvedValue([makeChannel("c3", { name: "Bugs", kind: "form", form_anchor: "abc" })]),
    });
    fireEvent.click(await screen.findByRole("button", { name: "intake_channels.actions.rotate_form" }));
    fireEvent.click(await screen.findByRole("button", { name: "common.cancel" }));
    await waitFor(() => expect(screen.queryByText("intake_channels.rotate_dialog.description_form")).toBeNull());
    expect(service.rotate).not.toHaveBeenCalled();
  });

  it("says when a failing mailbox is tried next", async () => {
    setup({
      list: vi.fn().mockResolvedValue([
        makeChannel("c1", {
          status: "error",
          last_error: "LOGIN failed",
          consecutive_failures: 4,
          next_poll_at: "2026-12-10T18:30:00Z",
        }),
      ]),
    });
    const error = await screen.findByTestId("channel-error");
    expect(error.textContent).toContain('"count":4');
    expect(error.textContent).toContain("intake_channels.next_try");
    expect(error.textContent).toMatch(/Dec 10/);
  });

  it("keeps a custom property mapping the builder cannot edit when a form is saved", async () => {
    const fields: TFormField[] = [
      { ...newField(0), id: "subject", label: "Subject", required: true, maps_to: "title" },
      {
        ...newField(1, "select"),
        id: "plan",
        label: "Plan",
        options: ["Pro", "Team"],
        maps_to: "property:3f1c9a52-8a0e-4c11-9a3e-2f1b7c5d9e10",
      },
    ];
    const form = makeChannel("c3", { name: "Bugs", kind: "form", form_anchor: "abc", form_fields: fields });
    const { service } = setup({
      list: vi.fn().mockResolvedValue([form]),
      update: vi.fn().mockResolvedValue(form),
    });
    fireEvent.click(await screen.findByRole("button", { name: "intake_channels.actions.edit" }));
    const labels = screen.getAllByLabelText("intake_channels.form.field_label");
    fireEvent.change(labels[0], { target: { value: "What happened?" } });
    fireEvent.click(button("intake_channels.dialog.save"));
    await waitFor(() => expect(service.update).toHaveBeenCalled());
    const sent = service.update.mock.calls[0][3];
    expect(sent.form_fields?.[0].label).toBe("What happened?");
    expect(sent.form_fields?.[1]).toEqual(fields[1]);
  });

  it("checks a form's fields before saving", async () => {
    const { service } = setup();
    fireEvent.click(await screen.findByRole("button", { name: "intake_channels.add.form" }));
    fireEvent.change(screen.getByLabelText("intake_channels.fields.name"), { target: { value: "Bugs" } });
    fireEvent.click(button("intake_channels.form.add_field"));
    fireEvent.click(button("intake_channels.dialog.save"));
    const rows = screen.getAllByTestId("form-field-row");
    expect(within(rows[3]).getByTestId("form-field-error").textContent).toBe(
      "intake_channels.form.errors.label_required"
    );
    expect(service.create).not.toHaveBeenCalled();
  });

  it("shows the API's form field errors on their rows", async () => {
    const { service } = setup({
      create: vi.fn().mockRejectedValue(
        new InboundServiceError(400, {
          error: "The form fields are not valid.",
          errors: { "form_fields[1]": { maps_to: "No active property with that id in this workspace." } },
        })
      ),
    });
    fireEvent.click(await screen.findByRole("button", { name: "intake_channels.add.form" }));
    fireEvent.change(screen.getByLabelText("intake_channels.fields.name"), { target: { value: "Bugs" } });
    fireEvent.click(button("intake_channels.dialog.save"));
    await waitFor(() => expect(service.create).toHaveBeenCalled());
    const rows = await screen.findAllByTestId("form-field-row");
    expect(await within(rows[1]).findByText(/No active property/)).toBeTruthy();
  });
});
