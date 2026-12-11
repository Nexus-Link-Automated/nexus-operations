/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { InboundServiceError } from "@plane/services";
import { fakeInboundService, makeSuggestion } from "@/components/inbound-channels/test-utils";
import { InboundChannelStore } from "@/store/inbound-channel.store";

const mocks = vi.hoisted(() => ({ store: undefined as unknown, setToast: vi.fn() }));

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) => (params ? `${key} ${JSON.stringify(params)}` : key),
  }),
}));
vi.mock("@plane/blocks/toast", () => ({ setToast: mocks.setToast }));
vi.mock("@/hooks/store/use-inbound-channel", () => ({ useInboundChannel: () => mocks.store }));

// oxlint-disable-next-line import/first -- the module under test must load after the mocks
import { IntakeSuggestions } from "./intake-suggestions";

function setup(
  overrides: Parameters<typeof fakeInboundService>[0] = {},
  canDecide = true,
  onApplied = vi.fn(),
  isAdmin = true
) {
  const service = fakeInboundService(overrides);
  mocks.store = new InboundChannelStore({ service });
  const view = render(
    <IntakeSuggestions
      workspaceSlug="acme"
      projectId="p1"
      workItemId="w1"
      canDecide={canDecide}
      isAdmin={isAdmin}
      onApplied={onApplied}
    />
  );
  return { service, view, onApplied };
}

const SUGGESTIONS = [
  makeSuggestion("s1"),
  makeSuggestion("s2", { kind: "priority", label: null, priority: "high" }),
  makeSuggestion("s3", {
    kind: "duplicate",
    label: null,
    duplicate_of: { id: "w9", name: "Login crash", sequence_id: 7, project_identifier: "SUP" },
    reason: "<img src=x onerror=alert(1)> same crash",
  }),
];

describe("IntakeSuggestions", () => {
  beforeEach(() => vi.clearAllMocks());

  it("lists open suggestions with their reasons as plain text", async () => {
    setup({ suggestions: vi.fn().mockResolvedValue({ ai_available: true, results: SUGGESTIONS }) });
    await waitFor(() => expect(screen.getAllByTestId("intake-suggestion")).toHaveLength(3));
    expect(screen.getByText(/intake_suggestions.label.*bug/)).toBeTruthy();
    expect(screen.getByText(/intake_suggestions.priority/)).toBeTruthy();
    expect(screen.getByText(/SUP-7/)).toBeTruthy();
    // The model's reason is shown as text, never parsed as HTML.
    expect(screen.getByText("<img src=x onerror=alert(1)> same crash")).toBeTruthy();
    expect(document.querySelector("img")).toBeNull();
  });

  it("applies one and tells the page to refresh the work item", async () => {
    const { service, onApplied } = setup({
      suggestions: vi.fn().mockResolvedValue({ ai_available: true, results: SUGGESTIONS }),
      decide: vi.fn().mockResolvedValue(makeSuggestion("s1", { status: "applied" })),
    });
    await waitFor(() => expect(screen.getAllByTestId("intake-suggestion")).toHaveLength(3));
    fireEvent.click(screen.getAllByRole("button", { name: "intake_suggestions.apply" })[0]);
    await waitFor(() => expect(service.decide).toHaveBeenCalledWith("acme", "p1", "w1", "s1", "apply"));
    await waitFor(() => expect(screen.getAllByTestId("intake-suggestion")).toHaveLength(2));
    expect(onApplied).toHaveBeenCalled();
  });

  it("dismisses without refreshing the work item", async () => {
    const { service, onApplied } = setup({
      suggestions: vi.fn().mockResolvedValue({ ai_available: true, results: [makeSuggestion("s1")] }),
      decide: vi.fn().mockResolvedValue(makeSuggestion("s1", { status: "dismissed" })),
    });
    fireEvent.click(await screen.findByRole("button", { name: "intake_suggestions.dismiss" }));
    await waitFor(() => expect(service.decide).toHaveBeenCalledWith("acme", "p1", "w1", "s1", "dismiss"));
    expect(await screen.findByText("intake_suggestions.none")).toBeTruthy();
    expect(onApplied).not.toHaveBeenCalled();
  });

  it("shows a refusal and reloads", async () => {
    const { service } = setup({
      suggestions: vi.fn().mockResolvedValue({ ai_available: true, results: [makeSuggestion("s1")] }),
      decide: vi
        .fn()
        .mockRejectedValue(new InboundServiceError(409, { error: "Already decided.", code: "SUGGESTION_DECIDED" })),
    });
    fireEvent.click(await screen.findByRole("button", { name: "intake_suggestions.apply" }));
    await waitFor(() =>
      expect(mocks.setToast).toHaveBeenCalledWith(
        expect.objectContaining({ type: "error", message: "Already decided." })
      )
    );
    expect(service.suggestions).toHaveBeenCalledTimes(2);
  });

  it("shows no buttons to someone who cannot decide", async () => {
    setup({ suggestions: vi.fn().mockResolvedValue({ ai_available: true, results: SUGGESTIONS }) }, false);
    await waitFor(() => expect(screen.getAllByTestId("intake-suggestion")).toHaveLength(3));
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("is hidden with no AI provider and no suggestions, and for guests", async () => {
    const { view } = setup({ suggestions: vi.fn().mockResolvedValue({ ai_available: false, results: [] }) });
    await waitFor(() => expect(mocks.store).toBeTruthy());
    await waitFor(() => expect(view.container.innerHTML).toBe(""));
    const guest = setup({ suggestions: vi.fn().mockRejectedValue(new InboundServiceError(403, { error: "No." })) });
    await waitFor(() => expect(guest.view.container.innerHTML).toBe(""));
  });

  it("asks the AI again", async () => {
    const { service } = setup({ suggestions: vi.fn().mockResolvedValue({ ai_available: true, results: [] }) });
    fireEvent.click(await screen.findByRole("button", { name: "intake_suggestions.ask_again" }));
    await waitFor(() => expect(service.refreshSuggestions).toHaveBeenCalledWith("acme", "p1", "w1"));
    expect(await screen.findByRole("button", { name: "intake_suggestions.refresh" })).toBeTruthy();
  });

  it("asks before marking the item a duplicate", async () => {
    const { service, onApplied } = setup({
      suggestions: vi.fn().mockResolvedValue({ ai_available: true, results: [SUGGESTIONS[2]] }),
      decide: vi.fn().mockResolvedValue({ ...SUGGESTIONS[2], status: "applied" }),
    });
    fireEvent.click(await screen.findByRole("button", { name: "intake_suggestions.apply" }));
    // Marking a duplicate closes the intake item: nothing is sent until it is confirmed.
    expect(await screen.findByText(/intake_suggestions.duplicate_dialog.description.*SUP-7/)).toBeTruthy();
    expect(service.decide).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "intake_suggestions.duplicate_dialog.confirm" }));
    await waitFor(() => expect(service.decide).toHaveBeenCalledWith("acme", "p1", "w1", "s3", "apply"));
    await waitFor(() => expect(onApplied).toHaveBeenCalled());
  });

  it("does not mark a duplicate when the question is cancelled", async () => {
    const { service } = setup({
      suggestions: vi.fn().mockResolvedValue({ ai_available: true, results: [SUGGESTIONS[2]] }),
    });
    fireEvent.click(await screen.findByRole("button", { name: "intake_suggestions.apply" }));
    fireEvent.click(await screen.findByRole("button", { name: "common.cancel" }));
    await waitFor(() => expect(screen.queryByText(/duplicate_dialog.description/)).toBeNull());
    expect(service.decide).not.toHaveBeenCalled();
  });

  it("says when the suggestions could not be loaded, and tries again", async () => {
    const suggestions = vi
      .fn()
      .mockRejectedValueOnce(new InboundServiceError(500, "<html>"))
      .mockResolvedValue({ ai_available: true, results: [makeSuggestion("s1")] });
    setup({ suggestions });
    const error = await screen.findByTestId("intake-suggestions-error");
    expect(error.textContent).toContain("intake_suggestions.load_failed");
    fireEvent.click(screen.getByRole("button", { name: "intake_suggestions.retry" }));
    expect(await screen.findByTestId("intake-suggestion")).toBeTruthy();
    expect(screen.queryByTestId("intake-suggestions-error")).toBeNull();
  });

  it("lets only admins mark a duplicate, and says why to everyone else", async () => {
    const { service } = setup(
      { suggestions: vi.fn().mockResolvedValue({ ai_available: true, results: [SUGGESTIONS[0], SUGGESTIONS[2]] }) },
      true,
      vi.fn(),
      false
    );
    await waitFor(() => expect(screen.getAllByTestId("intake-suggestion")).toHaveLength(2));
    const [label, duplicate] = screen.getAllByRole("button", { name: "intake_suggestions.apply" });
    // Labels and priority stay open to members; the duplicate's Apply is disabled and explained.
    expect(label.hasAttribute("disabled")).toBe(false);
    expect(duplicate.hasAttribute("disabled")).toBe(true);
    expect(screen.getByTestId("duplicate-admin-only").textContent).toContain("intake_suggestions.admin_only");
    fireEvent.click(duplicate);
    expect(screen.queryByText(/duplicate_dialog.description/)).toBeNull();
    expect(service.decide).not.toHaveBeenCalled();
  });

  it("explains an admin-only refusal from the API", async () => {
    setup({
      suggestions: vi.fn().mockResolvedValue({ ai_available: true, results: [SUGGESTIONS[2]] }),
      decide: vi.fn().mockRejectedValue(new InboundServiceError(403, { error: "Only admins.", code: "ADMIN_ONLY" })),
    });
    fireEvent.click(await screen.findByRole("button", { name: "intake_suggestions.apply" }));
    fireEvent.click(await screen.findByRole("button", { name: "intake_suggestions.duplicate_dialog.confirm" }));
    await waitFor(() =>
      expect(mocks.setToast).toHaveBeenCalledWith(
        expect.objectContaining({ type: "error", message: "intake_suggestions.admin_only" })
      )
    );
  });

  it("says plainly when the project's hourly AI budget is used up", async () => {
    setup({
      suggestions: vi.fn().mockResolvedValue({ ai_available: true, results: [] }),
      refreshSuggestions: vi
        .fn()
        .mockRejectedValue(new InboundServiceError(429, { error: "Used up.", code: "AI_BUDGET_USED" })),
    });
    fireEvent.click(await screen.findByRole("button", { name: "intake_suggestions.ask_again" }));
    await waitFor(() =>
      expect(mocks.setToast).toHaveBeenCalledWith({
        type: "error",
        title: "intake_suggestions.budget_used_title",
        message: "intake_suggestions.budget_used",
      })
    );
    // Not taken as asked: the button still offers to ask.
    expect(screen.getByRole("button", { name: "intake_suggestions.ask_again" })).toBeTruthy();
  });

  it("never turns a reason's markdown or links into markup", async () => {
    const reason = "See [the fix](https://evil.example/login) or https://evil.example **now**";
    setup({
      suggestions: vi.fn().mockResolvedValue({ ai_available: true, results: [makeSuggestion("s1", { reason })] }),
    });
    expect(await screen.findByText(reason)).toBeTruthy();
    expect(document.querySelector("a")).toBeNull();
    expect(document.querySelector("strong")).toBeNull();
  });
});
