/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AutomationServiceError } from "@plane/services";
import { AutomationRuleStore } from "@/store/automation-rule.store";
import type { TRole } from "./test-utils";
import { fakeAutomationService, makeRule, makeRun, permissionsFor } from "./test-utils";

const mocks = vi.hoisted(() => ({
  store: undefined as unknown,
  role: "admin" as string,
  userId: "u-me",
  setToast: vi.fn(),
  fetchIssueWithIdentifier: vi.fn(),
}));

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) => (params ? `${key} ${JSON.stringify(params)}` : key),
  }),
}));
vi.mock("@plane/blocks/toast", () => ({ setToast: mocks.setToast }));
vi.mock("@/hooks/store/use-automation-rule", () => ({ useAutomationRule: () => mocks.store }));
vi.mock("@/hooks/store/use-chat", () => ({ useChat: () => ({ joinedChannels: [], browsableChannels: [] }) }));
vi.mock("@/hooks/store/use-issue-detail", () => ({
  useIssueDetail: () => ({ fetchIssueWithIdentifier: mocks.fetchIssueWithIdentifier }),
}));
vi.mock("@/hooks/store/use-label", () => ({
  useLabel: () => ({ getProjectLabels: () => [], fetchProjectLabels: vi.fn().mockResolvedValue([]) }),
}));
vi.mock("@/hooks/store/use-member", () => ({
  useMember: () => ({
    getUserDetails: () => undefined,
    project: { getProjectMemberIds: () => [], fetchProjectMembers: vi.fn().mockResolvedValue([]) },
    workspace: { workspaceMemberIds: [] },
  }),
}));
vi.mock("@/hooks/store/use-project", () => ({
  useProject: () => ({ workspaceProjectIds: [], getProjectById: () => undefined }),
}));
vi.mock("@/hooks/store/use-project-state", () => ({
  useProjectState: () => ({ getProjectStates: () => [], fetchProjectStates: vi.fn().mockResolvedValue([]) }),
}));
vi.mock("@/hooks/store/user", () => ({
  useUser: () => ({ data: { id: mocks.userId } }),
  useUserPermissions: () =>
    mocks.role === "ws-admin-member"
      ? permissionsFor("member", "admin")
      : mocks.role === "ws-admin-outside"
        ? permissionsFor("none", "admin")
        : permissionsFor(mocks.role as TRole),
}));

// oxlint-disable-next-line import/first -- the module under test must load after the mocks
import { AutomationRulesSection } from "./rules-section";

function setup(overrides: Parameters<typeof fakeAutomationService>[0] = {}) {
  const service = fakeAutomationService(overrides);
  mocks.store = new AutomationRuleStore({ service });
  const view = render(<AutomationRulesSection workspaceSlug="acme" projectId="p1" />);
  return { service, ...view };
}

describe("AutomationRulesSection", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.role = "admin";
    mocks.userId = "u-me";
  });

  it("shows the empty state with the way to start for an admin", async () => {
    setup();
    expect(await screen.findByText("automation_rules.empty.title")).toBeTruthy();
    expect(screen.getByText("automation_rules.empty.admin")).toBeTruthy();
    await waitFor(() => expect(screen.getByRole("button", { name: "automation_rules.new_rule" })).toBeTruthy());
  });

  it("lists rules with their trigger, last run and switch", async () => {
    setup({
      list: vi.fn().mockResolvedValue([
        makeRule("r1", {
          name: "Escalate",
          last_run: { id: "x", status: "failed", created_at: "2026-12-01T10:00:00Z" },
        }),
        makeRule("r2", { name: "Quiet", enabled: false, rate_limited_count: 3 }),
      ]),
    });
    const rows = await screen.findAllByTestId("automation-rule");
    expect(rows).toHaveLength(2);
    expect(within(rows[0]).getByText("Escalate")).toBeTruthy();
    expect(within(rows[0]).getByText("automation_rules.run_status.failed")).toBeTruthy();
    expect(within(rows[1]).getByText(/automation_rules.rate_limited/)).toBeTruthy();
    const switches = screen.getAllByRole("switch");
    expect(switches[0].getAttribute("aria-checked")).toBe("true");
    expect(switches[1].getAttribute("aria-checked")).toBe("false");
  });

  it("lets a member see, run and read history but not change rules", async () => {
    mocks.role = "member";
    setup({ list: vi.fn().mockResolvedValue([makeRule("r1")]) });
    await screen.findByTestId("automation-rule");
    expect(screen.queryByRole("button", { name: "automation_rules.new_rule" })).toBeNull();
    expect(screen.queryByRole("button", { name: "automation_rules.edit_button" })).toBeNull();
    expect(screen.queryByRole("button", { name: "automation_rules.delete_button" })).toBeNull();
    expect(screen.getByRole("button", { name: "automation_rules.run_button" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "automation_rules.history_button" })).toBeTruthy();
    expect(
      screen.getByRole("switch").hasAttribute("disabled") ||
        screen.getByRole("switch").getAttribute("aria-disabled") === "true"
    ).toBe(true);
  });

  it("lets a member dry-run a saved rule from the run dialog without running it", async () => {
    mocks.role = "member";
    mocks.fetchIssueWithIdentifier.mockResolvedValue({ id: "w-7" });
    const { service } = setup({
      list: vi.fn().mockResolvedValue([makeRule("r1")]),
      test: vi.fn().mockResolvedValue({
        trigger_matched: null,
        conditions_matched: true,
        condition_results: [],
        actions: [
          { index: 0, type: "set_priority", valid: true, plan: "Set the priority of APP-7 to high.", error: "" },
        ],
        would_run: true,
      }),
    });
    await screen.findByTestId("automation-rule");
    fireEvent.click(screen.getByRole("button", { name: "automation_rules.run_button" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "APP-7" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "automation_rules.run_dialog.test" }));
    const result = await within(dialog).findByTestId("dry-run-result");
    expect(within(result).getByText("Set the priority of APP-7 to high.")).toBeTruthy();
    expect(service.test).toHaveBeenCalledWith({ workspaceSlug: "acme", projectId: "p1" }, "r1", "w-7");
    expect(service.run).not.toHaveBeenCalled();
  });

  it("names a work item key that does not exist when running", async () => {
    mocks.fetchIssueWithIdentifier.mockRejectedValue(new Error("404"));
    const { service } = setup({ list: vi.fn().mockResolvedValue([makeRule("r1")]) });
    await screen.findByTestId("automation-rule");
    fireEvent.click(screen.getByRole("button", { name: "automation_rules.run_button" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "APP-999" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "automation_rules.run_dialog.confirm" }));
    await waitFor(() =>
      expect(mocks.setToast).toHaveBeenCalledWith(
        expect.objectContaining({ message: "automation_rules.errors.work_item_not_found" })
      )
    );
    expect(service.run).not.toHaveBeenCalled();
  });

  it("gives a workspace admin who is a project member the admin controls", async () => {
    mocks.role = "ws-admin-member";
    setup({ list: vi.fn().mockResolvedValue([makeRule("r1")]) });
    await screen.findByTestId("automation-rule");
    expect(screen.getByRole("button", { name: "automation_rules.edit_button" })).toBeTruthy();
  });

  it("shows nothing to a workspace admin outside the project", () => {
    mocks.role = "ws-admin-outside";
    const { service, container } = setup();
    expect(container.textContent).toBe("");
    expect(service.list).not.toHaveBeenCalled();
  });

  it("loads older runs on request and refreshes the newest", async () => {
    const listRunsPage = vi
      .fn()
      .mockResolvedValueOnce({ results: [makeRun("run1", { status: "queued" })], nextCursor: "1:1:0" })
      .mockResolvedValueOnce({ results: [makeRun("run0", { status: "failed" })], nextCursor: null })
      .mockResolvedValueOnce({ results: [makeRun("run1", { status: "succeeded" })], nextCursor: "1:1:0" });
    setup({ list: vi.fn().mockResolvedValue([makeRule("r1")]), listRunsPage });
    await screen.findByTestId("automation-rule");
    fireEvent.click(screen.getByRole("button", { name: "automation_rules.history_button" }));
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText("automation_rules.run_status.queued")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "automation_rules.history.load_more" }));
    expect(await within(dialog).findByText("automation_rules.run_status.failed")).toBeTruthy();
    await waitFor(() =>
      expect(within(dialog).queryByRole("button", { name: "automation_rules.history.load_more" })).toBeNull()
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "automation_rules.history.refresh" }));
    expect(await within(dialog).findByText("automation_rules.run_status.succeeded")).toBeTruthy();
    expect(within(dialog).queryByText("automation_rules.run_status.queued")).toBeNull();
  });

  it("offers a member only a dry run of someone else's coding-job rule, and says why", async () => {
    mocks.role = "member";
    const coding = makeRule("r1", {
      owner: "u-ada",
      owner_name: "Ada",
      actions: [{ type: "start_coding_job", config: { job_action: "fix_bug", agent: "codex" } }],
    });
    const { service } = setup({
      list: vi.fn().mockResolvedValue([coding]),
      test: vi.fn().mockResolvedValue({
        trigger_matched: null,
        conditions_matched: true,
        condition_results: [],
        actions: [],
        would_run: true,
      }),
    });
    const row = await screen.findByTestId("automation-rule");
    // The types arrive after the rules; the row follows them.
    await waitFor(() => expect(within(row).queryByRole("button", { name: "automation_rules.run_button" })).toBeNull());
    expect(within(row).getByText(/automation_rules.runs_as \{"name":"Ada"\}/)).toBeTruthy();
    fireEvent.click(within(row).getByRole("button", { name: "automation_rules.test_button" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByTestId("run-not-allowed").textContent).toBe(
      "automation_rules.errors.RULE_RUN_NOT_ALLOWED"
    );
    expect(within(dialog).queryByRole("button", { name: "automation_rules.run_dialog.confirm" })).toBeNull();
    fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "APP-1" } });
    mocks.fetchIssueWithIdentifier.mockResolvedValue({ id: "w-1" });
    fireEvent.click(within(dialog).getByRole("button", { name: "automation_rules.run_dialog.test" }));
    await within(dialog).findByTestId("dry-run-result");
    expect(service.run).not.toHaveBeenCalled();
  });

  it("lets the owner run their own coding-job rule, and a member any other rule", async () => {
    mocks.role = "member";
    mocks.userId = "u-ada";
    setup({
      list: vi
        .fn()
        .mockResolvedValue([
          makeRule("r1", { owner: "u-ada", actions: [{ type: "start_coding_job", config: {} }] }),
          makeRule("r2", { owner: "u-bob" }),
        ]),
    });
    const rows = await screen.findAllByTestId("automation-rule");
    await waitFor(() => expect(screen.getAllByRole("button", { name: "automation_rules.run_button" })).toHaveLength(2));
    expect(rows).toHaveLength(2);
  });

  it("explains a run the API refuses", async () => {
    const { service } = setup({
      list: vi.fn().mockResolvedValue([makeRule("r1")]),
      run: vi.fn().mockRejectedValue(new AutomationServiceError(403, { error: "No.", code: "RULE_RUN_NOT_ALLOWED" })),
    });
    await screen.findByTestId("automation-rule");
    fireEvent.click(screen.getByRole("button", { name: "automation_rules.run_button" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByRole("textbox"), {
      target: { value: "0b9f6c1e-0000-4000-8000-000000000001" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "automation_rules.run_dialog.confirm" }));
    await waitFor(() =>
      expect(mocks.setToast).toHaveBeenCalledWith(
        expect.objectContaining({ message: "automation_rules.errors.RULE_RUN_NOT_ALLOWED" })
      )
    );
    expect(service.run).toHaveBeenCalled();
  });

  it("shows nothing to a guest and makes no request", () => {
    mocks.role = "guest";
    const { service, container } = setup();
    expect(container.textContent).toBe("");
    expect(service.list).not.toHaveBeenCalled();
  });

  it("shows why the rules could not load", async () => {
    setup({ list: vi.fn().mockRejectedValue(new AutomationServiceError(500, { error: "Database down" })) });
    expect((await screen.findByRole("alert")).textContent).toBe("Database down");
  });

  it("switches a rule off", async () => {
    const { service } = setup({
      list: vi.fn().mockResolvedValue([makeRule("r1")]),
      update: vi.fn().mockResolvedValue(makeRule("r1", { enabled: false })),
    });
    await screen.findByTestId("automation-rule");
    fireEvent.click(screen.getByRole("switch"));
    await waitFor(() =>
      expect(service.update).toHaveBeenCalledWith({ workspaceSlug: "acme", projectId: "p1" }, "r1", { enabled: false })
    );
  });

  it("runs a rule on a work item found by its key and opens its history", async () => {
    mocks.fetchIssueWithIdentifier.mockResolvedValue({ id: "w-42" });
    const { service } = setup({
      list: vi.fn().mockResolvedValue([makeRule("r1")]),
      run: vi.fn().mockResolvedValue(makeRun("run1", { status: "queued" })),
      listRunsPage: vi.fn().mockResolvedValue({ results: [makeRun("run1", { status: "queued" })], nextCursor: null }),
    });
    await screen.findByTestId("automation-rule");
    fireEvent.click(screen.getByRole("button", { name: "automation_rules.run_button" }));
    const dialog = await screen.findByRole("dialog");
    const confirm = within(dialog).getByRole("button", { name: "automation_rules.run_dialog.confirm" });
    // set_priority needs a work item: nothing to run on yet.
    expect(confirm.hasAttribute("disabled")).toBe(true);
    fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "app-42" } });
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(service.run).toHaveBeenCalledWith({ workspaceSlug: "acme", projectId: "p1" }, "r1", "w-42")
    );
    expect(mocks.fetchIssueWithIdentifier).toHaveBeenCalledWith("acme", "APP", "42");
    expect(await screen.findByText(/automation_rules.history.title/)).toBeTruthy();
  });

  it("deletes a rule after confirming", async () => {
    const { service } = setup({ list: vi.fn().mockResolvedValue([makeRule("r1")]) });
    await screen.findByTestId("automation-rule");
    fireEvent.click(screen.getByRole("button", { name: "automation_rules.delete_button" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "automation_rules.delete_dialog.confirm" }));
    await waitFor(() => expect(service.remove).toHaveBeenCalledWith({ workspaceSlug: "acme", projectId: "p1" }, "r1"));
    await waitFor(() => expect(screen.queryByTestId("automation-rule")).toBeNull());
  });

  it("shows a run's details in the history", async () => {
    setup({
      list: vi.fn().mockResolvedValue([makeRule("r1")]),
      listRunsPage: vi.fn().mockResolvedValue({ results: [makeRun("run1", { status: "failed" })], nextCursor: null }),
      getRun: vi.fn().mockResolvedValue(
        makeRun("run1", {
          status: "failed",
          error: "Action 1 (set_priority) failed.",
          action_results: [{ index: 0, type: "set_priority", status: "failed", detail: {}, error: "Gone" }],
          condition_results: [{ field: "priority", op: "eq", value: "low", actual: "low", result: true }],
        })
      ),
    });
    await screen.findByTestId("automation-rule");
    fireEvent.click(screen.getByRole("button", { name: "automation_rules.history_button" }));
    fireEvent.click(await screen.findByText("automation_rules.run_status.failed"));
    const detail = await screen.findByTestId("run-detail");
    await waitFor(() => expect(within(detail).getByText("Gone")).toBeTruthy());
    expect(within(detail).getByText("Action 1 (set_priority) failed.")).toBeTruthy();
    expect(within(detail).getByText("automation_rules.results.held")).toBeTruthy();
  });
});
