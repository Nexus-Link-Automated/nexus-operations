/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { ReactNode } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { TAutomationActionResult } from "@plane/types";
import type { TRuleForm } from "./helpers";
import {
  actionNeedsWorkItem,
  agentTaskDetail,
  canRunByHand,
  emptyRuleForm,
  formToWrite,
  recipeToForm,
  validateRuleForm,
} from "./helpers";
import { makeAgentTypes, makeRule } from "./test-utils";

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) => (params ? `${key} ${JSON.stringify(params)}` : key),
  }),
}));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

// oxlint-disable-next-line import/first -- the modules under test must load after the mocks
import { AutomationAgentTaskForm } from "./agent-task-form";
// oxlint-disable-next-line import/first
import { AgentTaskOutcome, AutomationRunDetail } from "./run-history";

const t = (key: string) => key;
const types = makeAgentTypes();
const agentInfo = types.actions.find((item) => item.key === "run_agent_task");

const result = (detail: Record<string, unknown>): TAutomationActionResult => ({
  index: 0,
  type: "run_agent_task",
  status: "succeeded",
  detail,
  error: "",
});

const DETAIL = {
  agent_task_id: "t1",
  agent_id: "a1",
  agent: "Maia",
  output: "channel",
  status: "succeeded",
  pending: false,
  session_id: "0".repeat(32),
  attempts: 1,
  started_at: null,
  finished_at: null,
  error_code: "",
  error: "",
  refused_tool_calls: 0,
  output_ref: { url: "/acme/messages/c1?message=m1", message_id: "m1" },
} as const;

describe("agent task helpers", () => {
  it("needs a work item only for a comment", () => {
    expect(actionNeedsWorkItem(agentInfo, { output: "work_item_comment" })).toBe(true);
    expect(actionNeedsWorkItem(agentInfo, { output: "channel" })).toBe(false);
    expect(
      actionNeedsWorkItem(
        types.actions.find((item) => item.key === "add_comment"),
        {}
      )
    ).toBe(true);
    expect(actionNeedsWorkItem(undefined, {})).toBe(false);
  });

  it("reads the agent task out of a run_agent_task result only", () => {
    expect(agentTaskDetail(result({ ...DETAIL }))?.agent).toBe("Maia");
    expect(agentTaskDetail(result({}))).toBeNull();
    expect(agentTaskDetail({ ...result({ ...DETAIL }), type: "notify" })).toBeNull();
  });

  it("fills a new rule from a recipe and leaves the agent and channel to choose", () => {
    const recipe = types.recipes![0];
    const form = recipeToForm(recipe);
    expect(form.name).toBe("Weekly project status");
    expect(form.trigger_type).toBe("schedule");
    expect(form.trigger_config).toEqual({ cron: "0 9 * * 1", timezone: "Europe/Berlin" });
    expect(form.actions[0].config.agent_id).toBeUndefined();
    // A copy: editing the form never changes the recipe.
    form.actions[0].config.prompt = "changed";
    expect(recipe.rule.actions[0].config.prompt).toBe("Status of {{project.name}}");
    const errors = validateRuleForm(t, form, types);
    expect(errors["actions[0].config.agent_id"]).toBe("automation_rules.builder.required");
    expect(errors["actions[0].config.channel_id"]).toBe("automation_rules.builder.required");
  });

  it("asks for a channel only when the answer goes to one", () => {
    const form: TRuleForm = {
      ...emptyRuleForm(),
      name: "Agent",
      trigger_type: "work_item_created",
      actions: [
        {
          type: "run_agent_task",
          config: { agent_id: "a1", prompt: "Hi", permission_level: "read_only", output: "owner_dm" },
        },
      ],
    };
    expect(validateRuleForm(t, form, types)).toEqual({});
    form.actions[0].config.output = "channel";
    expect(Object.keys(validateRuleForm(t, form, types))).toEqual(["actions[0].config.channel_id"]);
    form.actions[0].config.max_minutes = 61;
    expect(validateRuleForm(t, form, types)["actions[0].config.max_minutes"]).toBeTruthy();
    expect(formToWrite(form).actions[0].type).toBe("run_agent_task");
  });

  it("runs by hand only for the owner and admins, as the API decides", () => {
    const rule = makeRule("r1", {
      owner: "u1",
      actions: [{ type: "run_agent_task", config: { output: "owner_dm" } }],
    });
    expect(canRunByHand(rule, types, { canManage: false, userId: "u2" })).toBe(false);
    expect(canRunByHand(rule, types, { canManage: false, userId: "u1" })).toBe(true);
    expect(canRunByHand(rule, types, { canManage: true, userId: "u2" })).toBe(true);
  });
});

describe("AutomationAgentTaskForm", () => {
  const setup = (
    value: Record<string, unknown>,
    props: Partial<Parameters<typeof AutomationAgentTaskForm>[0]> = {}
  ) => {
    const onChange = vi.fn();
    render(
      <AutomationAgentTaskForm
        idPrefix="action-0"
        value={value}
        onChange={onChange}
        agents={types.agents!}
        channels={[{ value: "c1", label: "#ops" }]}
        variables={types.template_variables}
        hasWorkItem={false}
        {...props}
      />
    );
    return onChange;
  };

  it("shows the agent, prompt, level, target, channel and time limit", () => {
    setup({ agent_id: "a1", prompt: "Hi", permission_level: "read_only", output: "channel", max_minutes: 10 });
    expect(screen.getByLabelText("automation_rules.fields.prompt")).toBeTruthy();
    expect(screen.getByText("automation_rules.agent_task.level_hint.read_only")).toBeTruthy();
    expect(screen.getByText("automation_rules.agent_task.channel_hint")).toBeTruthy();
    expect((screen.getByLabelText("automation_rules.fields.max_minutes") as HTMLInputElement).value).toBe("10");
  });

  it("says so when no agent is enabled", () => {
    setup({ output: "owner_dm" }, { agents: [] });
    expect(screen.getByText("automation_rules.agent_task.no_agents")).toBeTruthy();
    // No channel to choose for a DM.
    expect(screen.queryByText("automation_rules.agent_task.channel_hint")).toBeNull();
  });

  it("inserts a variable where the cursor is", () => {
    const onChange = setup({ prompt: "Hello world", output: "owner_dm" });
    const prompt = screen.getByLabelText("automation_rules.fields.prompt") as HTMLTextAreaElement;
    prompt.setSelectionRange(6, 6);
    fireEvent.click(screen.getByRole("button", { name: "{{project.name}}" }));
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ prompt: "Hello {{project.name}}world" }));
  });

  it("warns that a comment needs a work item", () => {
    setup({ output: "work_item_comment" });
    expect(screen.getByText("automation_rules.agent_task.no_work_item")).toBeTruthy();
  });

  it("says who reads the answer, for each target", () => {
    setup({ output: "channel" });
    expect(screen.getByTestId("agent-task-visibility").textContent).toBe(
      "automation_rules.agent_task.visibility.channel"
    );
    cleanup();
    setup({ output: "work_item_comment" });
    expect(screen.getByTestId("agent-task-visibility").textContent).toBe(
      "automation_rules.agent_task.visibility.work_item_comment"
    );
  });

  it("shows the API's errors at their fields", () => {
    setup({ output: "channel" }, { errors: { channel_id: "Choose the channel to post in.", "": "Not allowed." } });
    expect(screen.getByText("Choose the channel to post in.")).toBeTruthy();
    expect(screen.getByText("Not allowed.")).toBeTruthy();
  });
});

describe("the agent task in the run log", () => {
  it("shows the session state and links to the answer, never the answer", () => {
    render(<AgentTaskOutcome detail={{ ...DETAIL, attempts: 2, refused_tool_calls: 3 }} />);
    expect(screen.getByText('automation_rules.history.agent {"name":"Maia"}')).toBeTruthy();
    expect(screen.getByText("automation_rules.agent_task.status.succeeded")).toBeTruthy();
    expect(screen.getByText('automation_rules.history.attempts {"count":2}')).toBeTruthy();
    expect(screen.getByText('automation_rules.history.refused {"count":3}')).toBeTruthy();
    const link = screen.getByRole("link", { name: "automation_rules.history.open_answer" });
    expect(link.getAttribute("href")).toBe("/acme/messages/c1?message=m1");
  });

  it("has no link while the agent works, nor for an address outside the app", () => {
    const { rerender } = render(
      <AgentTaskOutcome detail={{ ...DETAIL, status: "running", pending: true, output_ref: undefined }} />
    );
    expect(screen.getByText("automation_rules.agent_task.status.running")).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();
    rerender(<AgentTaskOutcome detail={{ ...DETAIL, output_ref: { url: "https://evil.example/x" } }} />);
    expect(screen.queryByRole("link")).toBeNull();
    // Protocol-relative: another host.
    rerender(<AgentTaskOutcome detail={{ ...DETAIL, output_ref: { url: "//evil.example/x" } }} />);
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("is part of the run detail of a waiting run", () => {
    render(
      <AutomationRunDetail
        run={{
          id: "run1",
          rule: "r1",
          rule_name: "Weekly",
          project: "p1",
          work_item: null,
          event_id: "schedule:x",
          trigger_type: "schedule",
          event: {
            id: "schedule:x",
            kind: "schedule",
            workspace_id: "ws",
            project_id: "p1",
            issue_id: null,
            actor_id: null,
            changes: [],
            automation: null,
          },
          depth: 0,
          triggered_by: null,
          status: "waiting",
          is_finished: false,
          conditions_matched: true,
          condition_results: [],
          action_results: [result({ ...DETAIL, status: "running", pending: true, output_ref: undefined })],
          error: "",
          attempts: 1,
          started_at: null,
          finished_at: null,
          created_at: "2026-12-10T08:00:00Z",
        }}
      />
    );
    expect(screen.getByTestId("agent-task-outcome")).toBeTruthy();
  });
});
