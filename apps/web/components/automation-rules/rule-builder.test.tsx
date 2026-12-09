/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AutomationServiceError } from "@plane/services";
import { AutomationRuleStore } from "@/store/automation-rule.store";
import { EMPTY_OPTIONS } from "./config-form";
import { fakeAutomationService, makeRule, makeTypes } from "./test-utils";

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

  it("edits a rule and sends the whole definition", async () => {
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
    expect(data).toMatchObject({
      name: "Escalate bugs",
      trigger_type: "work_item_created",
      conditions: { all: [{ field: "priority", op: "eq", value: "low" }] },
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
});
