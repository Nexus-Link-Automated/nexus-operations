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
vi.mock("@/hooks/store/user", () => ({ useUserPermissions: () => permissionsFor(mocks.role as TRole) }));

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
  });

  it("shows the empty state with the way to start for an admin", async () => {
    setup();
    expect(await screen.findByText("automation_rules.empty.title")).toBeTruthy();
    expect(screen.getByText("automation_rules.empty.admin")).toBeTruthy();
    await waitFor(() => expect(screen.getByRole("button", { name: "automation_rules.new_rule" })).toBeTruthy());
  });

  it("lists rules with their trigger, last run and switch", async () => {
    setup({
      list: vi
        .fn()
        .mockResolvedValue([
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
      listRuns: vi.fn().mockResolvedValue([makeRun("run1", { status: "queued" })]),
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
      listRuns: vi.fn().mockResolvedValue([makeRun("run1", { status: "failed" })]),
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
