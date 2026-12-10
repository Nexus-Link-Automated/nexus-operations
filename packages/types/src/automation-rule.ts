/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

/** Automation rules (`plane.automation` in the API): a trigger, conditions and ordered actions. */

export type TAutomationTriggerType =
  | "work_item_created"
  | "work_item_updated"
  | "state_changed"
  | "label_added"
  | "assignee_changed"
  | "comment_added"
  | "customer_request_created"
  | "schedule"
  | "manual"
  // Later features register more trigger types; the builder renders any from the types endpoint.
  | (string & {});

export type TAutomationActionType =
  | "set_state"
  | "set_priority"
  | "set_assignees"
  | "set_labels"
  | "set_due_date"
  | "add_comment"
  | "notify"
  | "start_coding_job"
  | "call_webhook"
  | "create_work_item"
  | (string & {});

export type TAutomationRuleScope = "project" | "workspace";

/** One comparison: `{"field", "op", "value"}`. */
export type TAutomationComparison = { field: string; op: string; value?: unknown };

/** `{"all": [...]}` (AND) or `{"any": [...]}` (OR); items are comparisons or nested groups. `{}` always holds. */
export type TAutomationConditionGroup =
  | { all: TAutomationCondition[] }
  | { any: TAutomationCondition[] }
  | Record<string, never>;

export type TAutomationCondition = TAutomationComparison | TAutomationConditionGroup;

export type TAutomationAction = { type: TAutomationActionType; config: Record<string, unknown> };

export type TAutomationRunStatus = "queued" | "running" | "not_matched" | "succeeded" | "failed" | "skipped";

export type TAutomationRule = {
  id: string;
  workspace: string;
  project: string | null;
  scope: TAutomationRuleScope;
  name: string;
  description: string;
  enabled: boolean;
  trigger_type: TAutomationTriggerType;
  trigger_config: Record<string, unknown>;
  conditions: TAutomationConditionGroup;
  /** Write-only secrets are left out (a webhook shows `has_secret`). */
  actions: TAutomationAction[];
  owner: string | null;
  owner_name: string | null;
  run_on_automation_events: boolean;
  max_runs_per_hour: number;
  next_run_at: string | null;
  last_run_at: string | null;
  last_run: { id: string; status: TAutomationRunStatus; created_at: string } | null;
  rate_limited_count: number;
  last_rate_limited_at: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};

/** What a create sends; an update sends any part of it. */
export type TAutomationRuleWrite = {
  name: string;
  description?: string;
  enabled?: boolean;
  trigger_type: TAutomationTriggerType;
  trigger_config?: Record<string, unknown>;
  conditions?: TAutomationConditionGroup;
  actions: TAutomationAction[];
  run_on_automation_events?: boolean;
  max_runs_per_hour?: number;
};

export type TAutomationChange = {
  field: string;
  old: string | null;
  new: string | null;
  old_id: string | null;
  new_id: string | null;
  old_group?: string | null;
  new_group?: string | null;
};

export type TAutomationEvent = {
  id: string;
  kind: string;
  workspace_id: string;
  project_id: string | null;
  issue_id: string | null;
  actor_id: string | null;
  changes: TAutomationChange[];
  comment?: { id: string | null; text: string };
  customer_request?: { id: string; name: string; customer_id: string };
  automation: { depth: number; rule_id: string; run_id: string | null } | null;
  at?: string;
};

export type TAutomationConditionResult = {
  field: string;
  op: string;
  value: unknown;
  actual: unknown;
  result: boolean;
};

export type TAutomationActionResult = {
  index: number;
  type: TAutomationActionType;
  status: "succeeded" | "failed" | "skipped";
  detail: Record<string, unknown>;
  error: string;
};

export type TAutomationRun = {
  id: string;
  rule: string;
  rule_name: string | null;
  project: string | null;
  work_item: string | null;
  event_id: string;
  trigger_type: TAutomationTriggerType;
  event: TAutomationEvent;
  depth: number;
  triggered_by: string | null;
  status: TAutomationRunStatus;
  is_finished: boolean;
  conditions_matched: boolean | null;
  condition_results: TAutomationConditionResult[];
  action_results: TAutomationActionResult[];
  error: string;
  attempts: number;
  started_at: string | null;
  finished_at: string | null;
  created_at: string;
  /** Run detail only: the rule as it was when it ran. */
  definition?: Pick<TAutomationRule, "name" | "trigger_type" | "trigger_config" | "conditions" | "actions">;
};

/** A dry run: what the rule would do now, changing nothing. */
export type TAutomationDryRun = {
  trigger_matched: boolean | null;
  conditions_matched: boolean;
  condition_results: TAutomationConditionResult[];
  actions: { index: number; type: TAutomationActionType; valid: boolean; plan: string; error: string }[];
  would_run: boolean;
};

/** A JSON schema as the types endpoint serves it (the subset the builder renders). */
export type TAutomationSchema = {
  type?: string;
  properties?: Record<string, TAutomationSchema>;
  required?: string[];
  enum?: string[];
  const?: unknown;
  items?: TAutomationSchema;
  maxItems?: number;
  uniqueItems?: boolean;
  minimum?: number;
  maximum?: number;
  maxLength?: number;
  minLength?: number;
  pattern?: string;
  format?: string;
  oneOf?: { required?: string[] }[];
  additionalProperties?: boolean;
};

export type TAutomationTriggerTypeInfo = {
  key: TAutomationTriggerType;
  label: string;
  description: string;
  scopes: TAutomationRuleScope[];
  config_schema: TAutomationSchema;
  provides_work_item: boolean;
};

export type TAutomationActionTypeInfo = {
  key: TAutomationActionType;
  label: string;
  description: string;
  scopes: TAutomationRuleScope[];
  config_schema: TAutomationSchema;
  needs_work_item: boolean;
  provides_work_item: boolean;
  sensitive: boolean;
  /** Acts with the rule owner's rights (a coding job runs on the owner's machines). Not served by every API version. */
  acts_as_owner?: boolean;
};

export type TAutomationFieldType = "id" | "enum" | "priority" | "text" | "ids" | "date" | "bool";

export type TAutomationTypes = {
  triggers: TAutomationTriggerTypeInfo[];
  actions: TAutomationActionTypeInfo[];
  conditions: {
    fields: { key: string; type: TAutomationFieldType; description: string }[];
    operators: Record<TAutomationFieldType, string[]>;
    max_depth: number;
    max_comparisons: number;
  };
  template_variables: { key: string; description: string }[];
  max_actions: number;
  max_depth: number;
};

/** Refusal codes the automation endpoints send. */
export type TAutomationErrorCode =
  | "INVALID_RULE"
  | "AGENT_SESSION_NOT_ALLOWED"
  | "RULE_RATE_LIMITED"
  | "RULE_NOT_RUNNABLE"
  | "RULE_RUN_NOT_ALLOWED";
