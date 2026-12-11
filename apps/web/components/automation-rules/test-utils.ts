/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { vi } from "vitest";
import { EUserPermissions } from "@plane/constants";
import type { TAutomationRule, TAutomationRun, TAutomationTypes } from "@plane/types";
import type { TAutomationStoreService } from "@/store/automation-rule.store";

/** Test data and fakes shared by the automation rule tests. */

export const makeRule = (id: string, overrides: Partial<TAutomationRule> = {}): TAutomationRule => ({
  id,
  workspace: "ws",
  project: "p1",
  scope: "project",
  name: `Rule ${id}`,
  description: "",
  enabled: true,
  trigger_type: "work_item_created",
  trigger_config: {},
  conditions: {},
  actions: [{ type: "set_priority", config: { priority: "high" } }],
  owner: "u1",
  owner_name: "Ada",
  run_on_automation_events: false,
  max_runs_per_hour: 60,
  next_run_at: null,
  last_run_at: null,
  last_run: null,
  rate_limited_count: 0,
  last_rate_limited_at: null,
  created_by: "u1",
  created_at: "2026-12-01T10:00:00Z",
  updated_at: "2026-12-01T10:00:00Z",
  ...overrides,
});

export const makeRun = (id: string, overrides: Partial<TAutomationRun> = {}): TAutomationRun => ({
  id,
  rule: "r1",
  rule_name: "Rule r1",
  project: "p1",
  work_item: "w1",
  event_id: `manual:${id}`,
  trigger_type: "manual",
  event: {
    id: `manual:${id}`,
    kind: "manual",
    workspace_id: "ws",
    project_id: "p1",
    issue_id: "w1",
    actor_id: "u1",
    changes: [],
    automation: null,
  },
  depth: 0,
  triggered_by: "u1",
  status: "succeeded",
  is_finished: true,
  conditions_matched: true,
  condition_results: [],
  action_results: [{ index: 0, type: "set_priority", status: "succeeded", detail: {}, error: "" }],
  error: "",
  attempts: 1,
  started_at: "2026-12-01T10:00:00Z",
  finished_at: "2026-12-01T10:00:01Z",
  created_at: "2026-12-01T10:00:00Z",
  ...overrides,
});

export const makeTypes = (): TAutomationTypes => ({
  triggers: [
    {
      key: "work_item_created",
      label: "Work item created",
      description: "A work item is created.",
      scopes: ["project", "workspace"],
      config_schema: { type: "object", properties: {}, additionalProperties: false },
      provides_work_item: true,
    },
    {
      key: "state_changed",
      label: "State changed",
      description: "The state changes.",
      scopes: ["project", "workspace"],
      config_schema: {
        type: "object",
        properties: {
          to_state_id: { type: "string" },
          to_state_group: { type: "string", enum: ["started", "completed"] },
        },
      },
      provides_work_item: true,
    },
    {
      key: "schedule",
      label: "On a schedule",
      description: "Cron.",
      scopes: ["project", "workspace"],
      config_schema: {
        type: "object",
        properties: { cron: { type: "string" }, timezone: { type: "string" } },
        required: ["cron"],
      },
      provides_work_item: false,
    },
    {
      key: "customer_request_created",
      label: "Customer request created",
      description: "Workspace only.",
      scopes: ["workspace"],
      config_schema: { type: "object", properties: {} },
      provides_work_item: false,
    },
  ],
  actions: [
    {
      key: "set_priority",
      label: "Set priority",
      description: "",
      scopes: ["project", "workspace"],
      config_schema: {
        type: "object",
        properties: { priority: { type: "string", enum: ["none", "low", "medium", "high", "urgent"] } },
        required: ["priority"],
      },
      needs_work_item: true,
      provides_work_item: false,
      sensitive: false,
    },
    {
      key: "set_state",
      label: "Set state",
      description: "",
      scopes: ["project", "workspace"],
      config_schema: {
        type: "object",
        properties: { state_id: { type: "string" }, state_group: { type: "string", enum: ["started", "completed"] } },
        oneOf: [{ required: ["state_id"] }, { required: ["state_group"] }],
      },
      needs_work_item: true,
      provides_work_item: false,
      sensitive: false,
    },
    {
      key: "add_comment",
      label: "Add comment",
      description: "",
      scopes: ["project", "workspace"],
      config_schema: {
        type: "object",
        properties: { text: { type: "string", minLength: 1, maxLength: 5000 } },
        required: ["text"],
      },
      needs_work_item: true,
      provides_work_item: false,
      sensitive: false,
    },
    {
      key: "set_labels",
      label: "Set labels",
      description: "",
      scopes: ["project"],
      config_schema: {
        type: "object",
        properties: { mode: { type: "string", enum: ["add", "remove", "set"] }, label_ids: { type: "array" } },
        required: ["mode", "label_ids"],
      },
      needs_work_item: true,
      provides_work_item: false,
      sensitive: false,
    },
    {
      key: "set_due_date",
      label: "Set due date",
      description: "",
      scopes: ["project", "workspace"],
      config_schema: {
        type: "object",
        properties: {
          date: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" },
          days_from_now: { type: "integer", minimum: 0, maximum: 3650 },
          clear: { const: true },
        },
        oneOf: [{ required: ["date"] }, { required: ["days_from_now"] }, { required: ["clear"] }],
      },
      needs_work_item: true,
      provides_work_item: false,
      sensitive: false,
    },
    {
      key: "start_coding_job",
      label: "Start coding job",
      description: "",
      scopes: ["project"],
      config_schema: {
        type: "object",
        properties: { job_action: { type: "string", enum: ["fix_bug"] }, agent: { type: "string", enum: ["codex"] } },
        required: ["job_action", "agent"],
      },
      needs_work_item: true,
      provides_work_item: false,
      sensitive: false,
      acts_as_owner: true,
    },
    {
      key: "call_webhook",
      label: "Call webhook",
      description: "",
      scopes: ["project", "workspace"],
      config_schema: { type: "object", properties: { url: { type: "string" } }, required: ["url"] },
      needs_work_item: false,
      provides_work_item: false,
      sensitive: true,
    },
    {
      key: "create_work_item",
      label: "Create work item",
      description: "",
      scopes: ["project", "workspace"],
      config_schema: {
        type: "object",
        properties: { project_id: { type: "string" }, name: { type: "string" } },
        required: ["name"],
      },
      needs_work_item: false,
      provides_work_item: true,
      sensitive: false,
    },
  ],
  conditions: {
    fields: [
      { key: "priority", type: "priority", description: "" },
      { key: "label_ids", type: "ids", description: "" },
      { key: "target_date", type: "date", description: "" },
    ],
    operators: {
      id: ["eq"],
      enum: ["eq"],
      priority: ["eq", "in", "gte", "is_empty"],
      text: ["eq"],
      ids: ["contains", "contains_any"],
      date: ["before"],
      bool: ["eq"],
    },
    max_depth: 3,
    max_comparisons: 50,
  },
  template_variables: [{ key: "work_item.name", description: "" }],
  max_actions: 20,
  max_depth: 3,
});

/** The fake service: every method a `vi.fn()` the test can inspect or re-program. */
export const fakeAutomationService = (overrides: Partial<TAutomationStoreService> = {}) =>
  ({
    getTypes: vi.fn().mockResolvedValue(makeTypes()),
    list: vi.fn().mockResolvedValue([]),
    create: vi.fn(),
    update: vi.fn(),
    remove: vi.fn().mockResolvedValue(undefined),
    test: vi.fn(),
    testDraft: vi.fn(),
    run: vi.fn(),
    listRunsPage: vi.fn().mockResolvedValue({ results: [], nextCursor: null }),
    getRun: vi.fn(),
    ...overrides,
  }) as unknown as { [K in keyof TAutomationStoreService]: ReturnType<typeof vi.fn> } & TAutomationStoreService;

export type TRole = "admin" | "member" | "guest" | "none";

const ROLE_VALUE: Record<TRole, number | undefined> = {
  admin: EUserPermissions.ADMIN,
  member: EUserPermissions.MEMBER,
  guest: EUserPermissions.GUEST,
  none: undefined,
};

/** The permission store fields `useAutomationAccess` reads, for project p1 of workspace "acme". */
export const permissionsFor = (projectRole: TRole, workspaceRole: TRole = "member") => ({
  workspaceProjectsPermissions: { acme: ROLE_VALUE[projectRole] ? { p1: ROLE_VALUE[projectRole] } : {} },
  getWorkspaceRoleByWorkspaceSlug: () => ROLE_VALUE[workspaceRole],
});

/** The types with the run_agent_task action, an agent and the recipes, as an API with scheduled agents serves them. */
export const makeAgentTypes = (): TAutomationTypes => {
  const types = makeTypes();
  return {
    ...types,
    actions: [
      ...types.actions,
      {
        key: "run_agent_task",
        label: "Run an agent",
        description: "",
        scopes: ["project", "workspace"],
        config_schema: {
          type: "object",
          properties: {
            agent_id: { type: "string", format: "uuid" },
            prompt: { type: "string", minLength: 1, maxLength: 8000 },
            permission_level: { type: "string", enum: ["read_only", "ask_writes"] },
            output: { type: "string", enum: ["channel", "owner_dm", "work_item_comment"] },
            channel_id: { type: "string", format: "uuid" },
            max_minutes: { type: "integer", minimum: 1, maximum: 60 },
          },
          required: ["agent_id", "prompt", "permission_level", "output"],
          additionalProperties: false,
        },
        needs_work_item: false,
        needs_work_item_when: { output: "work_item_comment" },
        provides_work_item: false,
        sensitive: false,
        acts_as_owner: true,
      },
    ],
    template_variables: [
      { key: "work_item.name", description: "The work item's title" },
      { key: "project.name", description: "The project's name" },
    ],
    agents: [{ id: "a1", name: "Maia", slug: "maia", adapter: "claude" }],
    recipes: [
      {
        key: "weekly_project_status",
        name: "Weekly project status",
        description: "Mondays at 09:00, an agent posts last week's status in a channel.",
        scopes: ["project"],
        rule: {
          name: "Weekly project status",
          trigger_type: "schedule",
          trigger_config: { cron: "0 9 * * 1", timezone: "Europe/Berlin" },
          conditions: {},
          actions: [
            {
              type: "run_agent_task",
              config: {
                prompt: "Status of {{project.name}}",
                permission_level: "read_only",
                output: "channel",
                max_minutes: 10,
              },
            },
          ],
        },
        to_fill: ["actions[0].config.agent_id", "actions[0].config.channel_id"],
      },
      {
        key: "workspace_only",
        name: "Workspace only",
        description: "Not offered in a project.",
        scopes: ["workspace"],
        rule: {
          name: "W",
          trigger_type: "schedule",
          trigger_config: { cron: "0 9 * * 1" },
          conditions: {},
          actions: [],
        },
        to_fill: [],
      },
    ],
  };
};
