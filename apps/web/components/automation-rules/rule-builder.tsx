/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useMemo, useState } from "react";
import { observer } from "mobx-react";
// plane imports
import { Button } from "@makeplane/propel/components/button";
import { CheckboxField } from "@makeplane/propel/components/checkbox-field";
import {
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogHeading,
  DialogMain,
  DialogTitle,
} from "@makeplane/propel/components/dialog";
import { InputField } from "@makeplane/propel/components/input-field";
import { SelectField } from "@makeplane/propel/components/select-field";
import { setToast } from "@plane/blocks/toast";
import { useTranslation } from "@plane/i18n";
import type { TAutomationScope } from "@plane/services";
import type { TAutomationAction, TAutomationDryRun, TAutomationRule, TAutomationTypes } from "@plane/types";
// hooks
import { useAutomationRule } from "@/hooks/store/use-automation-rule";
// local imports
import { AutomationAgentTaskForm } from "./agent-task-form";
import { AutomationConditionsEditor } from "./conditions-editor";
import type { TPickerOptions } from "./config-form";
import { AutomationConfigForm } from "./config-form";
import { AutomationDryRunResult } from "./dry-run-result";
import type { TRuleForm } from "./helpers";
import {
  AGENT_TASK,
  automationErrorMessage,
  automationFieldErrors,
  changedFields,
  defaultConfig,
  emptyRuleForm,
  formToWrite,
  labelOr,
  MAX_RUNS_PER_HOUR,
  recipeToForm,
  ruleActsAsOwner,
  ruleToForm,
  validateRuleForm,
} from "./helpers";

type Props = {
  scope: TAutomationScope;
  types: TAutomationTypes;
  options: TPickerOptions;
  /** The rule to edit; a new rule when left out. */
  rule?: TAutomationRule;
  /** Turns what the user typed (a key such as APP-12, or an id) into a work item id; throws when there is none. */
  resolveWorkItem: (text: string) => Promise<string>;
  /** Who is editing: a rule acting with its owner's rights becomes theirs when they change what it does. */
  currentUserId?: string;
  onClose: () => void;
};

/** The problems under `prefix.` in `errors`, keyed by what follows it. */
const under = (errors: Record<string, string>, prefix: string) =>
  Object.fromEntries(
    Object.entries(errors)
      .filter(([place]) => place === prefix || place.startsWith(`${prefix}.`))
      .map(([place, message]) => [place === prefix ? "" : place.slice(prefix.length + 1), message])
  );

/**
 * Creates or edits a rule: name, the trigger and its settings, conditions, the actions in order with their settings,
 * and the guards. "Test" dry-runs the rule as it stands in the form against a work item, changing nothing.
 */
export const AutomationRuleBuilder = observer(function AutomationRuleBuilder({
  scope,
  types,
  options,
  rule,
  resolveWorkItem,
  currentUserId,
  onClose,
}: Props) {
  const { t } = useTranslation();
  const { createRule, updateRule, testDraft } = useAutomationRule();
  const scopeName = scope.projectId ? "project" : "workspace";
  const triggers = useMemo(
    () => types.triggers.filter((trigger) => trigger.scopes.includes(scopeName)),
    [types, scopeName]
  );
  const actionTypes = useMemo(
    () => types.actions.filter((action) => action.scopes.includes(scopeName)),
    [types, scopeName]
  );
  const recipes = useMemo(
    () => (types.recipes ?? []).filter((recipe) => recipe.scopes.includes(scopeName)),
    [types, scopeName]
  );
  const [recipeKey, setRecipeKey] = useState<string>("");
  const [form, setForm] = useState<TRuleForm>(() => {
    if (rule) return ruleToForm(rule);
    const first = triggers[0];
    return { ...emptyRuleForm(), trigger_type: first?.key ?? "", trigger_config: defaultConfig(first?.config_schema) };
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | undefined>();
  const [isSaving, setIsSaving] = useState(false);
  const [testItem, setTestItem] = useState("");
  const [isTesting, setIsTesting] = useState(false);
  const [dryRun, setDryRun] = useState<TAutomationDryRun | null>(null);
  const [newActionType, setNewActionType] = useState<string>("");

  const trigger = types.triggers.find((item) => item.key === form.trigger_type);
  const recipe = recipes.find((item) => item.key === recipeKey);
  /** Whether the action at `index` has a work item: the trigger gives one, or an earlier action makes one. */
  const hasWorkItemAt = (index: number) =>
    !!trigger?.provides_work_item ||
    form.actions
      .slice(0, index)
      .some((action) => types.actions.find((item) => item.key === action.type)?.provides_work_item);
  const pickRecipe = (key: string) => {
    const picked = recipes.find((item) => item.key === key);
    if (!picked) return;
    setRecipeKey(key);
    setErrors({});
    setDryRun(null);
    setForm(recipeToForm(picked));
  };
  const usesCodingJobs = form.actions.some((action) => action.type === "start_coding_job");
  const set = <K extends keyof TRuleForm>(key: K, value: TRuleForm[K]) =>
    setForm((current) => ({ ...current, [key]: value }));
  const setAction = (index: number, action: TAutomationAction) =>
    set(
      "actions",
      form.actions.map((current, i) => (i === index ? action : current))
    );
  const moveAction = (index: number, by: number) => {
    const actions = [...form.actions];
    const [moved] = actions.splice(index, 1);
    actions.splice(index + by, 0, moved);
    set("actions", actions);
  };
  const addAction = (key: string) => {
    const actionType = types.actions.find((item) => item.key === key);
    if (!actionType) return;
    set("actions", [...form.actions, { type: key, config: defaultConfig(actionType.config_schema) }]);
    setNewActionType("");
  };

  const fail = (caught: unknown, title: string) => {
    const message = automationErrorMessage(t, caught);
    setErrors(automationFieldErrors(caught));
    setError(message);
    setToast({ type: "error", title, message });
  };

  const save = async () => {
    setError(undefined);
    // What the builder can check itself is shown before anything is sent; the API checks the rest.
    const found = validateRuleForm(t, form, types);
    setErrors(found);
    if (Object.keys(found).length > 0) {
      setError(t("automation_rules.builder.fix_errors"));
      return;
    }
    setIsSaving(true);
    try {
      if (rule) await updateRule(scope, rule.id, changedFields(form, rule));
      else await createRule(scope, formToWrite(form));
      setToast({
        type: "success",
        title: t(rule ? "automation_rules.toasts.updated" : "automation_rules.toasts.created"),
      });
      onClose();
    } catch (caught) {
      fail(caught, t("automation_rules.toasts.save_failed"));
    } finally {
      setIsSaving(false);
    }
  };

  const test = async () => {
    setError(undefined);
    setErrors({});
    setDryRun(null);
    setIsTesting(true);
    try {
      const workItemId = testItem.trim() ? await resolveWorkItem(testItem) : null;
      const { name: _name, ...data } = formToWrite(form, rule);
      setDryRun(await testDraft(scope, data, workItemId));
    } catch (caught) {
      fail(caught, t("automation_rules.toasts.test_failed"));
    } finally {
      setIsTesting(false);
    }
  };

  const busy = isSaving || isTesting;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent size="lg">
        <DialogMain>
          <DialogHeader>
            <DialogHeading>
              <DialogTitle>
                {t(rule ? "automation_rules.builder.edit_title" : "automation_rules.builder.new_title")}
              </DialogTitle>
              <DialogDescription>{t("automation_rules.builder.description")}</DialogDescription>
            </DialogHeading>
          </DialogHeader>
          <DialogBody>
            {rule && rule.owner !== currentUserId && ruleActsAsOwner(form, types) && (
              <p data-testid="owner-note" className="mb-4 text-body-xs-regular text-tertiary">
                {t(
                  usesCodingJobs ? "automation_rules.builder.owner_note" : "automation_rules.builder.owner_note_agent"
                )}
              </p>
            )}
            {!rule && recipes.length > 0 && (
              <section
                className="mb-6 flex flex-col gap-2 rounded-md border border-subtle p-3"
                aria-labelledby="automation-recipe-heading"
              >
                <h3 id="automation-recipe-heading" className="text-body-sm-medium text-primary">
                  {t("automation_rules.recipes.heading")}
                </h3>
                <SelectField<string>
                  label={t("automation_rules.recipes.label")}
                  size="lg"
                  width="auto"
                  placeholder={t("automation_rules.recipes.placeholder")}
                  options={recipes.map((item) => ({
                    value: item.key,
                    label: labelOr(t, `automation_rules.recipes.names.${item.key}`, item.name),
                  }))}
                  value={recipeKey}
                  onValueChange={(key) => key && pickRecipe(key)}
                  disabled={busy}
                />
                {recipe && (
                  <p data-testid="recipe-description" className="text-body-xs-regular text-tertiary">
                    {recipe.description} {t("automation_rules.recipes.fill_in")}
                  </p>
                )}
              </section>
            )}
            <form
              id="automation-rule-form"
              className="flex flex-col gap-6"
              noValidate
              onSubmit={(event) => {
                event.preventDefault();
                void save();
              }}
            >
              <section className="flex flex-col gap-3">
                <InputField
                  id="automation-rule-name"
                  name="name"
                  size="lg"
                  orientation="vertical"
                  label={t("automation_rules.builder.name")}
                  value={form.name}
                  disabled={busy}
                  {...(errors.name ? { error: errors.name } : {})}
                  onChange={(event) => set("name", event.target.value)}
                />
                <InputField
                  id="automation-rule-description"
                  name="description"
                  size="lg"
                  orientation="vertical"
                  label={t("automation_rules.builder.rule_description")}
                  value={form.description}
                  disabled={busy}
                  onChange={(event) => set("description", event.target.value)}
                />
              </section>

              <section className="flex flex-col gap-3" aria-labelledby="automation-trigger-heading">
                <h3 id="automation-trigger-heading" className="text-body-sm-medium text-primary">
                  {t("automation_rules.builder.when")}
                </h3>
                <SelectField<string>
                  label={t("automation_rules.builder.trigger")}
                  size="lg"
                  width="auto"
                  options={triggers.map((item) => ({
                    value: item.key,
                    label: labelOr(t, `automation_rules.triggers.${item.key}`, item.label),
                  }))}
                  value={form.trigger_type}
                  onValueChange={(key) => {
                    if (!key || key === form.trigger_type) return;
                    const next = types.triggers.find((item) => item.key === key);
                    setForm((current) => ({
                      ...current,
                      trigger_type: key,
                      trigger_config: defaultConfig(next?.config_schema),
                    }));
                  }}
                  disabled={busy}
                />
                {errors.trigger_type && (
                  <p className="text-body-xs-regular text-danger-primary">{errors.trigger_type}</p>
                )}
                {trigger && <p className="text-body-xs-regular text-tertiary">{trigger.description}</p>}
                {trigger && Object.keys(trigger.config_schema.properties ?? {}).length > 0 && (
                  <AutomationConfigForm
                    idPrefix="trigger"
                    schema={trigger.config_schema}
                    value={form.trigger_config}
                    onChange={(value) => set("trigger_config", value)}
                    options={options}
                    errors={under(errors, "trigger_config")}
                    disabled={busy}
                  />
                )}
              </section>

              <section className="flex flex-col gap-3" aria-labelledby="automation-conditions-heading">
                <h3 id="automation-conditions-heading" className="text-body-sm-medium text-primary">
                  {t("automation_rules.builder.if")}
                </h3>
                <AutomationConditionsEditor
                  value={form.conditions}
                  onChange={(value) => set("conditions", value)}
                  conditions={types.conditions}
                  errors={under(errors, "conditions")}
                  options={options}
                  disabled={busy}
                />
                {errors.conditions && <p className="text-body-xs-regular text-danger-primary">{errors.conditions}</p>}
              </section>

              <section className="flex flex-col gap-3" aria-labelledby="automation-actions-heading">
                <h3 id="automation-actions-heading" className="text-body-sm-medium text-primary">
                  {t("automation_rules.builder.then")}
                </h3>
                {form.actions.map((action, index) => {
                  const actionType = types.actions.find((item) => item.key === action.type);
                  const actionErrors = under(errors, `actions[${index}]`);
                  return (
                    <div
                      key={index}
                      data-testid="action-row"
                      className="flex flex-col gap-3 rounded-md border border-subtle p-3"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-body-sm-medium text-primary">
                          {index + 1}.{" "}
                          {labelOr(t, `automation_rules.actions.${action.type}`, actionType?.label ?? action.type)}
                        </span>
                        <div className="flex gap-1">
                          <Button
                            variant="secondary"
                            size="sm"
                            stretch="auto"
                            label={t("automation_rules.builder.move_up")}
                            disabled={busy || index === 0}
                            onClick={() => moveAction(index, -1)}
                          />
                          <Button
                            variant="secondary"
                            size="sm"
                            stretch="auto"
                            label={t("automation_rules.builder.move_down")}
                            disabled={busy || index === form.actions.length - 1}
                            onClick={() => moveAction(index, 1)}
                          />
                          <Button
                            variant="secondary"
                            size="sm"
                            stretch="auto"
                            label={t("automation_rules.builder.remove")}
                            disabled={busy}
                            onClick={() =>
                              set(
                                "actions",
                                form.actions.filter((_, i) => i !== index)
                              )
                            }
                          />
                        </div>
                      </div>
                      {actionType && action.type === AGENT_TASK && (
                        <AutomationAgentTaskForm
                          idPrefix={`action-${index}`}
                          value={action.config}
                          onChange={(config) => setAction(index, { ...action, config })}
                          agents={types.agents ?? []}
                          channels={options.channels}
                          variables={types.template_variables}
                          hasWorkItem={hasWorkItemAt(index)}
                          errors={under(actionErrors, "config")}
                          disabled={busy}
                        />
                      )}
                      {actionType && action.type !== AGENT_TASK && (
                        <AutomationConfigForm
                          idPrefix={`action-${index}`}
                          schema={actionType.config_schema}
                          value={action.config}
                          onChange={(config) => setAction(index, { ...action, config })}
                          options={options}
                          errors={under(actionErrors, "config")}
                          disabled={busy}
                        />
                      )}
                      {(actionErrors[""] || actionErrors.type) && (
                        <p className="text-body-xs-regular text-danger-primary">
                          {actionErrors[""] || actionErrors.type}
                        </p>
                      )}
                    </div>
                  );
                })}
                {errors.actions && <p className="text-body-xs-regular text-danger-primary">{errors.actions}</p>}
                {form.actions.length < types.max_actions && (
                  <SelectField<string>
                    label={t("automation_rules.builder.add_action")}
                    size="lg"
                    width="auto"
                    placeholder={t("automation_rules.builder.choose")}
                    options={actionTypes.map((item) => ({
                      value: item.key,
                      label: labelOr(t, `automation_rules.actions.${item.key}`, item.label),
                    }))}
                    value={newActionType}
                    onValueChange={(key) => key && addAction(key)}
                    disabled={busy}
                  />
                )}
              </section>

              <section className="flex flex-col gap-3" aria-labelledby="automation-guards-heading">
                <h3 id="automation-guards-heading" className="text-body-sm-medium text-primary">
                  {t("automation_rules.builder.guards")}
                </h3>
                <CheckboxField
                  size="md"
                  label={t("automation_rules.builder.run_on_automation_events")}
                  checked={form.run_on_automation_events}
                  disabled={busy}
                  onCheckedChange={(checked) => set("run_on_automation_events", checked)}
                />
                <InputField
                  id="automation-rule-max-runs"
                  name="max_runs_per_hour"
                  type="number"
                  size="lg"
                  orientation="vertical"
                  label={t("automation_rules.builder.max_runs_per_hour")}
                  min={MAX_RUNS_PER_HOUR.min}
                  max={MAX_RUNS_PER_HOUR.max}
                  // Empty while the user retypes it (0 is refused on save).
                  value={form.max_runs_per_hour ? String(form.max_runs_per_hour) : ""}
                  disabled={busy}
                  {...(errors.max_runs_per_hour ? { error: errors.max_runs_per_hour } : {})}
                  onChange={(event) => set("max_runs_per_hour", Number(event.target.value) || 0)}
                />
              </section>

              <section className="flex flex-col gap-3" aria-labelledby="automation-test-heading">
                <h3 id="automation-test-heading" className="text-body-sm-medium text-primary">
                  {t("automation_rules.builder.test_heading")}
                </h3>
                <div className="flex items-end gap-2">
                  <InputField
                    id="automation-rule-test-item"
                    name="test_work_item"
                    size="lg"
                    orientation="vertical"
                    label={t("automation_rules.builder.test_work_item")}
                    placeholder="APP-12"
                    value={testItem}
                    disabled={busy}
                    onChange={(event) => setTestItem(event.target.value)}
                  />
                  <Button
                    variant="secondary"
                    size="md"
                    stretch="auto"
                    loading={isTesting}
                    label={t("automation_rules.builder.test")}
                    disabled={busy}
                    onClick={() => void test()}
                  />
                </div>
                {dryRun && <AutomationDryRunResult result={dryRun} />}
              </section>

              {error && (
                <p role="alert" className="text-body-xs-regular text-danger-primary">
                  {error}
                  {errors[""] ? ` ${errors[""]}` : ""}
                </p>
              )}
            </form>
          </DialogBody>
        </DialogMain>
        <DialogActions>
          <Button
            variant="secondary"
            size="md"
            stretch="auto"
            label={t("common.cancel")}
            disabled={busy}
            onClick={onClose}
          />
          <Button
            type="submit"
            form="automation-rule-form"
            variant="primary"
            size="md"
            stretch="auto"
            loading={isSaving}
            label={t("automation_rules.builder.save")}
            disabled={busy}
          />
        </DialogActions>
      </DialogContent>
    </Dialog>
  );
});
