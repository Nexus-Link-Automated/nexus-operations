/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { describe, expect, it } from "vitest";
import { AutomationServiceError } from "@plane/services";
import {
  automationErrorMessage,
  conditionsFromForm,
  conditionsToForm,
  defaultConfig,
  formToWrite,
  oneOfKeys,
  parseConditionValue,
  parseWorkItemKey,
  ruleToForm,
} from "./helpers";
import { makeRule } from "./test-utils";

const t = (key: string) => key;

describe("automation helpers", () => {
  it("turns a top-level group into rows and back", () => {
    const form = conditionsToForm({ any: [{ field: "priority", op: "eq", value: "high" }] });
    expect(form).toEqual({ match: "any", rows: [{ field: "priority", op: "eq", value: "high" }], nested: false });
    expect(conditionsFromForm(form)).toEqual({ any: [{ field: "priority", op: "eq", value: "high" }] });
    expect(conditionsFromForm({ match: "all", rows: [], nested: false })).toEqual({});
    expect(conditionsToForm({})).toEqual({ match: "all", rows: [], nested: false });
  });

  it("keeps nested groups the rows cannot show unless the rows change", () => {
    const nested = {
      all: [
        { field: "priority", op: "eq", value: "high" },
        { any: [{ field: "label_ids", op: "contains", value: "l1" }] },
      ],
    };
    const rule = makeRule("r1", { conditions: nested });
    const form = ruleToForm(rule);
    expect(form.conditions.nested).toBe(true);
    expect(formToWrite(form, rule).conditions).toEqual(nested);
    const edited = { ...form, conditions: { ...form.conditions, rows: [], nested: false } };
    expect(formToWrite(edited, rule).conditions).toEqual({});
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
    expect(automationErrorMessage(t, new Error("x"))).toBe("automation_rules.errors.generic");
  });
});
