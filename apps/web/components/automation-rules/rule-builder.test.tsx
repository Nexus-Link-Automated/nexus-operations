/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AutomationServiceError } from "@plane/services";
import { AutomationRuleStore } from "@/store/automation-rule.store";
import { EMPTY_OPTIONS } from "./config-form";
import { AutomationInputError } from "./helpers";
import { fakeAutomationService, makeAgentTypes, makeRule, makeTypes } from "./test-utils";

const mocks = vi.hoisted(() => ({ store: undefined as unknown, setToast: vi.fn() }));

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) => (params ? `${key} ${JSON.stringify(params)}` : key),
  }),
}));
vi.mock("@plane/blocks/toast", () => ({ setToast: mocks.setToast }));
vi.mock("@/hooks/store/use-automation-rule", () => ({ useAutomationRule: () => mocks.store }));

// oxlint-disable-next-line import/first -- the module under test must load after the mocks
import { AutomationRuleBuilder } from "./rule-builder";

const SCOPE = { workspaceSlug: "acme", projectId: "p1" };

function setup(
  props: Partial<Parameters<typeof AutomationRuleBuilder>[0]> = {},
  overrides: Parameters<typeof fakeAutomationService>[0] = {}
) {
  const service = fakeAutomationService(overrides);
  mocks.store = new AutomationRuleStore({ service });
  const onClose = vi.fn();
  const resolveWorkItem = vi.fn().mockResolvedValue("w-1");
  render(
    <AutomationRuleBuilder
      scope={SCOPE}
      types={makeTypes()}
      options={{
        ...EMPTY_OPTIONS,
        labels: [
          { value: "l1", label: "bug" },
          { value: "l2", label: "ui" },
        ],
      }}
      resolveWorkItem={resolveWorkItem}
      onClose={onClose}
      {...props}
    />
  );
  return { service, onClose, resolveWorkItem };
}

const nameInput = () => screen.getByLabelText("automation_rules.builder.name") as HTMLInputElement;
const save = () => fireEvent.click(screen.getByRole("button", { name: "automation_rules.builder.save" }));

describe("AutomationRuleBuilder", () => {
  beforeEach(() => vi.clearAllMocks());

  it("starts a new rule on the first trigger and asks for a name and an action", async () => {
    const { service } = setup();
    expect(screen.getByText("automation_rules.builder.new_title")).toBeTruthy();
    expect(screen.getByText("A work item is created.")).toBeTruthy();
    save();
    expect(await screen.findByText("automation_rules.builder.name_required")).toBeTruthy();
    fireEvent.change(nameInput(), { target: { value: "Escalate" } });
    save();
    expect(await screen.findByText("automation_rules.builder.actions_required")).toBeTruthy();
    expect(service.create).not.toHaveBeenCalled();
  });

  it("edits a rule and sends what changed", async () => {
    const rule = makeRule("r1", {
      name: "Escalate",
      conditions: { all: [{ field: "priority", op: "eq", value: "low" }] },
      actions: [
        { type: "set_labels", config: { mode: "add", label_ids: ["l1"] } },
        { type: "add_comment", config: { text: "Seen {{work_item.key}}" } },
      ],
    });
    const { service, onClose } = setup({ rule }, { update: vi.fn().mockResolvedValue(rule) });
    expect(screen.getByText("automation_rules.builder.edit_title")).toBeTruthy();
    expect(screen.getAllByTestId("action-row")).toHaveLength(2);
    expect(screen.getAllByTestId("condition-row")).toHaveLength(1);
    // The labels picker: tick "ui" as well.
    fireEvent.click(screen.getByRole("checkbox", { name: "ui" }));
    // Move the comment first.
    const [, second] = screen.getAllByTestId("action-row");
    fireEvent.click(within(second).getByRole("button", { name: "automation_rules.builder.move_up" }));
    fireEvent.change(nameInput(), { target: { value: "Escalate bugs" } });
    save();
    await waitFor(() => expect(service.update).toHaveBeenCalled());
    const [scope, ruleId, data] = service.update.mock.calls[0];
    expect([scope, ruleId]).toEqual([SCOPE, "r1"]);
    // The trigger and the conditions were not touched: they are not sent (nor checked again).
    expect(data).toEqual({
      name: "Escalate bugs",
      actions: [
        { type: "add_comment", config: { text: "Seen {{work_item.key}}" } },
        { type: "set_labels", config: { mode: "add", label_ids: ["l1", "l2"] } },
      ],
    });
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it("shows each problem the API names next to its field", async () => {
    const rule = makeRule("r1", { actions: [{ type: "set_labels", config: { mode: "add", label_ids: ["l1"] } }] });
    setup(
      { rule },
      {
        update: vi.fn().mockRejectedValue(
          new AutomationServiceError(400, {
            error: "The rule is not valid.",
            code: "INVALID_RULE",
            errors: { "actions[0].config.label_ids": "Not labels of this project: l1." },
          })
        ),
      }
    );
    save();
    expect(await screen.findByText("Not labels of this project: l1.")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toBe("automation_rules.errors.INVALID_RULE");
  });

  it("keeps nested condition groups when a row is edited and saved", async () => {
    const group = { any: [{ field: "label_ids", op: "contains", value: "l1" }] };
    const rule = makeRule("r1", {
      conditions: { all: [{ field: "priority", op: "eq", value: "low" }, group] },
    });
    const { service } = setup({ rule }, { update: vi.fn().mockResolvedValue(rule) });
    expect(screen.getByTestId("nested-conditions").textContent).toContain('"count":1');
    // Change the row's value (priority: a picker), then add and remove a row: the group must survive all of it.
    // The mocked `t` returns keys, so labels fall back to the API's (or the raw value).
    const user = userEvent.setup();
    const [row] = screen.getAllByTestId("condition-row");
    await user.click(within(row).getByRole("combobox", { name: "automation_rules.builder.value" }));
    await user.click(await screen.findByRole("option", { name: "high" }));
    fireEvent.click(screen.getByRole("button", { name: "automation_rules.builder.add_condition" }));
    const added = screen.getAllByTestId("condition-row")[1];
    fireEvent.click(within(added).getByRole("button", { name: "automation_rules.builder.remove" }));
    save();
    await waitFor(() => expect(service.update).toHaveBeenCalled());
    expect(service.update.mock.calls[0][2].conditions).toEqual({
      all: [{ field: "priority", op: "eq", value: "high" }, group],
    });
  });

  it("checks the form before sending and shows each problem by its field", async () => {
    const { service } = setup();
    fireEvent.change(nameInput(), { target: { value: "Comment" } });
    // An add-comment action with no text, and a limit out of range.
    const user = userEvent.setup();
    await user.click(screen.getByRole("combobox", { name: "automation_rules.builder.add_action" }));
    await user.click(await screen.findByRole("option", { name: "Add comment" }));
    fireEvent.change(screen.getByLabelText("automation_rules.builder.max_runs_per_hour"), { target: { value: "" } });
    save();
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toBe("automation_rules.builder.fix_errors");
    const [action] = screen.getAllByTestId("action-row");
    expect(within(action).getByText("automation_rules.builder.required")).toBeTruthy();
    expect(screen.getByText(/automation_rules.builder.out_of_range/)).toBeTruthy();
    expect(service.create).not.toHaveBeenCalled();
    // Fixed: it goes out.
    fireEvent.change(within(action).getByLabelText("text"), { target: { value: "Seen" } });
    fireEvent.change(screen.getByLabelText("automation_rules.builder.max_runs_per_hour"), { target: { value: "30" } });
    service.create.mockResolvedValue(makeRule("new"));
    save();
    await waitFor(() => expect(service.create).toHaveBeenCalled());
    expect(service.create.mock.calls[0][1]).toMatchObject({
      name: "Comment",
      max_runs_per_hour: 30,
      actions: [{ type: "add_comment", config: { text: "Seen" } }],
    });
  });

  it("shows a work item key that does not resolve as such, not as a generic failure", async () => {
    const { service } = setup({
      rule: makeRule("r1"),
      resolveWorkItem: vi.fn().mockRejectedValue(new AutomationInputError("No work item with that key.")),
    });
    fireEvent.change(screen.getByLabelText("automation_rules.builder.test_work_item"), { target: { value: "APP-9" } });
    fireEvent.click(screen.getByRole("button", { name: "automation_rules.builder.test" }));
    expect((await screen.findByRole("alert")).textContent).toBe("No work item with that key.");
    expect(service.testDraft).not.toHaveBeenCalled();
  });

  it("warns an admin that saving a coding-job rule makes them its owner, but not the owner", () => {
    const rule = makeRule("r1", {
      owner: "u-owner",
      owner_name: "Ada",
      actions: [{ type: "start_coding_job", config: { job_action: "fix_bug", agent: "codex" } }],
    });
    setup({ rule, currentUserId: "u-admin" });
    expect(screen.getByTestId("owner-note").textContent).toBe("automation_rules.builder.owner_note");
  });

  it("does not warn the owner, nor about rules without a coding job", () => {
    setup({
      rule: makeRule("r1", { owner: "u-owner", actions: [{ type: "start_coding_job", config: {} }] }),
      currentUserId: "u-owner",
    });
    expect(screen.queryByTestId("owner-note")).toBeNull();
  });

  it("shows the API's project-membership refusal for create_work_item at the project field", async () => {
    const rule = makeRule("r1", {
      trigger_type: "schedule",
      trigger_config: { cron: "0 9 * * 1" },
      actions: [{ type: "create_work_item", config: { project_id: "p9", name: "Weekly" } }],
    });
    setup(
      { rule },
      {
        update: vi.fn().mockRejectedValue(
          new AutomationServiceError(400, {
            error: "The rule is not valid.",
            code: "INVALID_RULE",
            errors: { "actions[0].config.project_id": "You can only choose a project you are a member of." },
          })
        ),
      }
    );
    fireEvent.change(nameInput(), { target: { value: "Weekly triage" } });
    save();
    const [action] = await screen.findAllByTestId("action-row");
    expect(await within(action).findByText("You can only choose a project you are a member of.")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toBe("automation_rules.errors.INVALID_RULE");
  });

  it("adds and removes condition rows", () => {
    setup();
    fireEvent.click(screen.getByRole("button", { name: "automation_rules.builder.add_condition" }));
    fireEvent.click(screen.getByRole("button", { name: "automation_rules.builder.add_condition" }));
    expect(screen.getAllByTestId("condition-row")).toHaveLength(2);
    const [first] = screen.getAllByTestId("condition-row");
    fireEvent.click(within(first).getByRole("button", { name: "automation_rules.builder.remove" }));
    expect(screen.getAllByTestId("condition-row")).toHaveLength(1);
  });

  it("tests the rule as it stands in the form, on a work item, without saving", async () => {
    const rule = makeRule("r1");
    const { service, resolveWorkItem } = setup(
      { rule },
      {
        testDraft: vi.fn().mockResolvedValue({
          trigger_matched: null,
          conditions_matched: true,
          condition_results: [],
          actions: [
            { index: 0, type: "set_priority", valid: false, plan: "", error: "This action needs a work item." },
          ],
          would_run: false,
        }),
      }
    );
    fireEvent.change(screen.getByLabelText("automation_rules.builder.test_work_item"), { target: { value: "APP-3" } });
    fireEvent.click(screen.getByRole("button", { name: "automation_rules.builder.test" }));
    const result = await screen.findByTestId("dry-run-result");
    expect(resolveWorkItem).toHaveBeenCalledWith("APP-3");
    const [scope, data, workItemId] = service.testDraft.mock.calls[0];
    expect(scope).toEqual(SCOPE);
    expect(workItemId).toBe("w-1");
    expect(data).not.toHaveProperty("name");
    expect(data.actions).toEqual(rule.actions);
    expect(within(result).getByText("automation_rules.results.would_not_run")).toBeTruthy();
    expect(within(result).getByText("This action needs a work item.")).toBeTruthy();
    expect(service.create).not.toHaveBeenCalled();
    expect(service.update).not.toHaveBeenCalled();
  });

  describe("scheduled agents", () => {
    const agentSetup = (props: Partial<Parameters<typeof AutomationRuleBuilder>[0]> = {}) =>
      setup({
        types: makeAgentTypes(),
        options: { ...EMPTY_OPTIONS, channels: [{ value: "c1", label: "#ops" }] },
        ...props,
      });

    it("starts a new rule from a recipe; the agent and channel are left to choose", async () => {
      const { service } = agentSetup();
      const user = userEvent.setup();
      await user.click(screen.getByRole("combobox", { name: "automation_rules.recipes.label" }));
      // Only the recipes for this scope are offered.
      expect(screen.queryByRole("option", { name: "Workspace only" })).toBeNull();
      await user.click(await screen.findByRole("option", { name: "Weekly project status" }));
      expect(nameInput().value).toBe("Weekly project status");
      expect(screen.getByTestId("recipe-description").textContent).toContain("Mondays at 09:00");
      expect(screen.getByTestId("agent-task-form")).toBeTruthy();
      expect((screen.getByLabelText("automation_rules.fields.prompt") as HTMLTextAreaElement).value).toBe(
        "Status of {{project.name}}"
      );
      save();
      expect(await screen.findByRole("alert")).toBeTruthy();
      expect(screen.getAllByText("automation_rules.builder.required").length).toBe(2);
      expect(service.create).not.toHaveBeenCalled();

      await user.click(screen.getByRole("combobox", { name: "automation_rules.fields.agent_id" }));
      await user.click(await screen.findByRole("option", { name: "Maia" }));
      await user.click(screen.getByRole("combobox", { name: "automation_rules.fields.channel_id" }));
      await user.click(await screen.findByRole("option", { name: "#ops" }));
      service.create.mockResolvedValue(makeRule("new"));
      save();
      await waitFor(() => expect(service.create).toHaveBeenCalled());
      expect(service.create.mock.calls[0][1]).toMatchObject({
        name: "Weekly project status",
        trigger_type: "schedule",
        trigger_config: { cron: "0 9 * * 1", timezone: "Europe/Berlin" },
        actions: [
          {
            type: "run_agent_task",
            config: {
              agent_id: "a1",
              channel_id: "c1",
              prompt: "Status of {{project.name}}",
              permission_level: "read_only",
              output: "channel",
              max_minutes: 10,
            },
          },
        ],
      });
    });

    it("offers no recipes when editing a rule", () => {
      agentSetup({ rule: makeRule("r1") });
      expect(screen.queryByRole("combobox", { name: "automation_rules.recipes.label" })).toBeNull();
    });

    it("tells the editor of an agent rule that it will run as them", () => {
      agentSetup({
        rule: makeRule("r1", {
          owner: "someone-else",
          actions: [{ type: "run_agent_task", config: { agent_id: "a1", prompt: "x", output: "owner_dm" } }],
        }),
        currentUserId: "me",
      });
      expect(screen.getByTestId("owner-note").textContent).toBe("automation_rules.builder.owner_note_agent");
    });

    it("drops the channel when the answer goes elsewhere", async () => {
      const { service } = agentSetup({
        rule: makeRule("r1", {
          actions: [
            {
              type: "run_agent_task",
              config: {
                agent_id: "a1",
                prompt: "x",
                permission_level: "read_only",
                output: "channel",
                channel_id: "c1",
              },
            },
          ],
        }),
      });
      const user = userEvent.setup();
      await user.click(screen.getByRole("combobox", { name: "automation_rules.fields.output" }));
      await user.click(await screen.findByRole("option", { name: "automation_rules.values.owner_dm" }));
      service.update.mockResolvedValue(makeRule("r1"));
      save();
      await waitFor(() => expect(service.update).toHaveBeenCalled());
      expect(service.update.mock.calls[0][2].actions[0].config).toEqual({
        agent_id: "a1",
        prompt: "x",
        permission_level: "read_only",
        output: "owner_dm",
      });
    });
  });
});
