/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { describe, expect, it } from "vitest";
import { AutomationServiceError } from "@plane/services";
import type { TAutomationConditionGroup } from "@plane/types";
import {
  actsAsOwner,
  AutomationInputError,
  automationErrorMessage,
  canRunByHand,
  changedFields,
  conditionsFromForm,
  conditionsToForm,
  defaultConfig,
  emptyRuleForm,
  formToWrite,
  oneOfKeys,
  parseConditionValue,
  parseWorkItemKey,
  ruleActsAsOwner,
  ruleToForm,
  validateConfig,
  validateRuleForm,
} from "./helpers";
import { makeRule, makeTypes } from "./test-utils";

const t = (key: string) => key;

describe("automation helpers", () => {
  it("turns a top-level group into rows and back", () => {
    const form = conditionsToForm({ any: [{ field: "priority", op: "eq", value: "high" }] });
    expect(form).toEqual({ match: "any", rows: [{ field: "priority", op: "eq", value: "high" }], groups: [] });
    expect(conditionsFromForm(form)).toEqual({ any: [{ field: "priority", op: "eq", value: "high" }] });
    expect(conditionsFromForm({ match: "all", rows: [], groups: [] })).toEqual({});
    expect(conditionsToForm({})).toEqual({ match: "all", rows: [], groups: [] });
  });

  it("keeps nested groups the rows cannot show, whatever happens to the rows", () => {
    const group = { any: [{ field: "label_ids", op: "contains", value: "l1" }] };
    const nested = { all: [group, { field: "priority", op: "eq", value: "high" }] };
    const rule = makeRule("r1", { conditions: nested });
    const form = ruleToForm(rule);
    expect(form.conditions.groups).toEqual([group]);
    // Untouched: sent exactly as it was, order included.
    expect(formToWrite(form, rule).conditions).toEqual(nested);
    // A row changed: the group still goes back, after the rows.
    const changed = {
      ...form,
      conditions: { ...form.conditions, rows: [{ field: "priority", op: "eq", value: "urgent" }] },
    };
    expect(formToWrite(changed, rule).conditions).toEqual({
      all: [{ field: "priority", op: "eq", value: "urgent" }, group],
    });
    // Every row removed and AND switched to OR: the group stays, joined by OR.
    const emptied = { ...form, conditions: { ...form.conditions, match: "any" as const, rows: [] } };
    expect(formToWrite(emptied, rule).conditions).toEqual({ any: [group] });
  });

  it("reads a lone comparison at the top as one row instead of dropping it", () => {
    const lone = { field: "priority", op: "eq", value: "high" } as unknown as TAutomationConditionGroup;
    const rule = makeRule("r1", { conditions: lone });
    const form = ruleToForm(rule);
    expect(form.conditions.rows).toEqual([lone]);
    const renamed = { ...form, name: "Renamed" };
    expect(formToWrite(renamed, rule).conditions).toEqual(lone);
    const edited = {
      ...form,
      conditions: { ...form.conditions, rows: [{ field: "priority", op: "eq", value: "low" }] },
    };
    expect(formToWrite(edited, rule).conditions).toEqual({ all: [{ field: "priority", op: "eq", value: "low" }] });
  });

  it("finds what the schemas and conditions require before anything is sent", () => {
    const types = makeTypes();
    const form = {
      ...emptyRuleForm(),
      trigger_type: "schedule",
      trigger_config: {},
      conditions: {
        match: "all" as const,
        rows: [
          { field: "target_date", op: "before", value: "next week" },
          { field: "priority", op: "is_empty" },
          { field: "label_ids", op: "contains_any", value: [] },
        ],
        groups: [],
      },
      actions: [
        { type: "set_priority", config: {} },
        { type: "set_state", config: {} },
        { type: "add_comment", config: { text: "x".repeat(5001) } },
        { type: "set_due_date", config: { days_from_now: 9999 } },
      ],
      max_runs_per_hour: 0,
    };
    expect(validateRuleForm(t, form, types)).toEqual({
      name: "automation_rules.builder.name_required",
      "trigger_config.cron": "automation_rules.builder.required",
      "conditions.all[0].value": "automation_rules.builder.bad_format",
      "conditions.all[2].value": "automation_rules.builder.required",
      "actions[0].config.priority": "automation_rules.builder.required",
      "actions[1].config.state_id": "automation_rules.builder.required",
      "actions[2].config.text": "automation_rules.builder.too_long",
      "actions[3].config.days_from_now": "automation_rules.builder.out_of_range",
      max_runs_per_hour: "automation_rules.builder.out_of_range",
    });
    const fixed = {
      ...form,
      name: "Nightly",
      trigger_config: { cron: "0 9 * * 1" },
      conditions: { ...form.conditions, rows: [{ field: "target_date", op: "before", value: "today+3" }] },
      actions: [
        { type: "set_priority", config: { priority: "high" } },
        { type: "set_due_date", config: { date: "2026-12-24" } },
      ],
      max_runs_per_hour: 60,
    };
    expect(validateRuleForm(t, fixed, types)).toEqual({});
    expect(
      validateConfig(t, types.actions.find((a) => a.key === "set_due_date")?.config_schema, { date: "24.12.2026" })
    ).toEqual({ date: "automation_rules.builder.bad_format" });
  });

  it("sends only what an edit changed, and a new trigger with its config", () => {
    const rule = makeRule("r1", {
      trigger_type: "state_changed",
      trigger_config: { to_state_group: "completed" },
      actions: [{ type: "call_webhook", config: { url: "https://example.com/hook", has_secret: true } }],
    });
    const form = ruleToForm(rule);
    expect(changedFields(form, rule)).toEqual({});
    expect(changedFields({ ...form, name: "Renamed", max_runs_per_hour: 5 }, rule)).toEqual({
      name: "Renamed",
      max_runs_per_hour: 5,
    });
    expect(changedFields({ ...form, trigger_type: "schedule", trigger_config: { cron: "0 9 * * 1" } }, rule)).toEqual({
      trigger_type: "schedule",
      trigger_config: { cron: "0 9 * * 1" },
    });
  });

  it("lets only owners and admins run coding-job and webhook rules by hand", () => {
    const types = makeTypes();
    const coding = makeRule("r1", { owner: "u-owner", actions: [{ type: "start_coding_job", config: {} }] });
    const webhook = makeRule("r2", { owner: "u-owner", actions: [{ type: "call_webhook", config: {} }] });
    const plain = makeRule("r3", { owner: "u-owner" });
    const member = { canManage: false, userId: "u-member" };
    expect(canRunByHand(coding, types, member)).toBe(false);
    expect(canRunByHand(webhook, types, member)).toBe(false);
    expect(canRunByHand(plain, types, member)).toBe(true);
    expect(canRunByHand(coding, types, { canManage: false, userId: "u-owner" })).toBe(true);
    expect(canRunByHand(webhook, types, { canManage: true, userId: "u-member" })).toBe(true);
    expect(ruleActsAsOwner(coding, types)).toBe(true);
    expect(ruleActsAsOwner(webhook, types)).toBe(false);
    // An API that does not serve acts_as_owner yet: the coding job action is the one that acts as the owner.
    const { acts_as_owner: _flag, ...older } = types.actions.find((a) => a.key === "start_coding_job")!;
    expect(actsAsOwner(older)).toBe(true);
    expect(actsAsOwner({ key: "notify", sensitive: false })).toBe(false);
  });

  it("parses condition values by operator", () => {
    expect(parseConditionValue("in", "priority", "high, urgent ,")).toEqual(["high", "urgent"]);
    expect(parseConditionValue("is_empty", "date", "x")).toBeUndefined();
    expect(parseConditionValue("eq", "bool", "true")).toBe(true);
    expect(parseConditionValue("before", "date", " today+3 ")).toBe("today+3");
  });

  it("starts a config from its required enums and first alternative", () => {
    expect(
      defaultConfig({
        properties: { mode: { enum: ["add", "remove"] }, label_ids: {} },
        required: ["mode", "label_ids"],
      })
    ).toEqual({ mode: "add" });
    const setState = {
      properties: { state_id: {}, state_group: { enum: ["started"] } },
      oneOf: [{ required: ["state_id"] }, { required: ["state_group"] }],
    };
    expect(oneOfKeys(setState)).toEqual(["state_id", "state_group"]);
    expect(defaultConfig(setState)).toEqual({});
    expect(
      defaultConfig({ properties: { clear: { const: true }, date: {} }, oneOf: [{ required: ["clear"] }] })
    ).toEqual({
      clear: true,
    });
  });

  it("leaves empty values out of what is sent", () => {
    const form = { ...ruleToForm(makeRule("r1")), trigger_config: { field: "", to: "Done" } };
    form.actions = [{ type: "set_labels", config: { mode: "set", label_ids: [], extra: undefined } }];
    const write = formToWrite(form);
    expect(write.trigger_config).toEqual({ to: "Done" });
    expect(write.actions[0].config).toEqual({ mode: "set", label_ids: [] });
  });

  it("reads work item keys", () => {
    expect(parseWorkItemKey(" app-12 ")).toEqual(["APP", "12"]);
    expect(parseWorkItemKey("12")).toBeNull();
  });

  it("names refusals", () => {
    expect(automationErrorMessage(t, new AutomationServiceError(429, { code: "RULE_RATE_LIMITED", error: "x" }))).toBe(
      "automation_rules.errors.RULE_RATE_LIMITED"
    );
    expect(automationErrorMessage(t, new AutomationServiceError(400, { code: "INVALID_RULE", error: "x" }))).toBe(
      "automation_rules.errors.INVALID_RULE"
    );
    expect(automationErrorMessage(t, new AutomationServiceError(403, {}))).toBe("automation_rules.errors.forbidden");
    expect(
      automationErrorMessage(t, new AutomationServiceError(403, { code: "RULE_RUN_NOT_ALLOWED", error: "x" }))
    ).toBe("automation_rules.errors.RULE_RUN_NOT_ALLOWED");
    expect(
      automationErrorMessage(t, new AutomationServiceError(403, { code: "AGENT_SESSION_NOT_ALLOWED", error: "x" }))
    ).toBe("automation_rules.errors.AGENT_SESSION_NOT_ALLOWED");
    expect(automationErrorMessage(t, new Error("x"))).toBe("automation_rules.errors.generic");
    // What the user typed to pick a work item: its own (translated) message.
    expect(automationErrorMessage(t, new AutomationInputError("No work item with that key."))).toBe(
      "No work item with that key."
    );
  });
});
