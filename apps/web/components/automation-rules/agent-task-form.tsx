/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

// plane imports
import { InputField } from "@makeplane/propel/components/input-field";
import { SelectField } from "@makeplane/propel/components/select-field";
import { TextAreaField } from "@makeplane/propel/components/text-area-field";
import { useTranslation } from "@plane/i18n";
import type { TAutomationAgent, TAutomationTypes } from "@plane/types";
// local imports
import type { TOption } from "./config-form";

const LEVELS = ["read_only", "ask_writes"] as const;
const OUTPUTS = ["channel", "owner_dm", "work_item_comment"] as const;

type Props = {
  idPrefix: string;
  value: Record<string, unknown>;
  onChange: (value: Record<string, unknown>) => void;
  agents: TAutomationAgent[];
  channels: TOption[];
  variables: TAutomationTypes["template_variables"];
  /** Whether the run has a work item to comment on (the trigger gives one, or an earlier action makes one). */
  hasWorkItem: boolean;
  /** Problems by config key, as the API names them; "" for the whole action. */
  errors?: Record<string, string>;
  disabled?: boolean;
};

/**
 * The settings of a "Run an agent" action: the agent, the prompt (with the variables it may use), what the agent may
 * do, where its answer goes, and how long it may take. The agent works unattended with the rule owner's rights.
 */
export function AutomationAgentTaskForm({
  idPrefix,
  value,
  onChange,
  agents,
  channels,
  variables,
  hasWorkItem,
  errors = {},
  disabled,
}: Props) {
  const { t } = useTranslation();
  const promptId = `${idPrefix}-prompt`;
  const set = (key: string, next: unknown) => {
    const updated = { ...value };
    if (next === undefined || next === "") delete updated[key];
    else updated[key] = next;
    onChange(updated);
  };
  const prompt = typeof value.prompt === "string" ? value.prompt : "";
  const output = typeof value.output === "string" ? value.output : "channel";
  const level = typeof value.permission_level === "string" ? value.permission_level : "read_only";

  /** Put `{{key}}` where the cursor is in the prompt (at the end if it has never had focus). */
  const insertVariable = (key: string) => {
    const token = `{{${key}}}`;
    const element = document.getElementById(promptId) as HTMLTextAreaElement | null;
    const start = element?.selectionStart ?? prompt.length;
    const end = element?.selectionEnd ?? prompt.length;
    set("prompt", prompt.slice(0, start) + token + prompt.slice(end));
  };

  const error = (key: string) => errors[key];

  return (
    <div className="flex flex-col gap-3" data-testid="agent-task-form">
      {agents.length === 0 ? (
        <p className="text-body-xs-regular text-danger-primary">{t("automation_rules.agent_task.no_agents")}</p>
      ) : (
        <div className="flex flex-col gap-1">
          <SelectField<string>
            label={t("automation_rules.fields.agent_id")}
            size="lg"
            width="auto"
            options={agents.map((agent) => ({ value: agent.id, label: agent.name }))}
            value={typeof value.agent_id === "string" ? value.agent_id : ""}
            placeholder={t("automation_rules.builder.choose")}
            onValueChange={(next) => set("agent_id", next ?? undefined)}
            disabled={disabled}
          />
          {error("agent_id") && <p className="text-body-xs-regular text-danger-primary">{error("agent_id")}</p>}
        </div>
      )}

      <TextAreaField
        id={promptId}
        name="prompt"
        size="lg"
        resize="none"
        autoResize
        maxRows={12}
        label={t("automation_rules.fields.prompt")}
        hint={t("automation_rules.agent_task.prompt_hint")}
        value={prompt}
        disabled={disabled}
        {...(error("prompt") ? { error: error("prompt") } : {})}
        onChange={(event) => set("prompt", event.target.value)}
      />
      {variables.length > 0 && (
        <div className="flex flex-col gap-1" aria-label={t("automation_rules.agent_task.variables")}>
          <span className="text-body-xs-medium text-secondary">{t("automation_rules.agent_task.variables")}</span>
          <div className="flex flex-wrap gap-1">
            {variables.map((variable) => (
              <button
                key={variable.key}
                type="button"
                title={variable.description}
                disabled={disabled}
                className="font-mono rounded-sm border border-subtle px-1.5 py-0.5 text-caption-sm-regular text-secondary hover:bg-layer-transparent-hover"
                onClick={() => insertVariable(variable.key)}
              >
                {`{{${variable.key}}}`}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="flex flex-col gap-1">
        <SelectField<string>
          label={t("automation_rules.fields.permission_level")}
          size="lg"
          width="auto"
          options={LEVELS.map((key) => ({ value: key, label: t(`automation_rules.values.${key}`) }))}
          value={level}
          onValueChange={(next) => next && set("permission_level", next)}
          disabled={disabled}
        />
        <p className="text-body-xs-regular text-tertiary">{t(`automation_rules.agent_task.level_hint.${level}`)}</p>
      </div>

      <div className="flex flex-col gap-1">
        <SelectField<string>
          label={t("automation_rules.fields.output")}
          size="lg"
          width="auto"
          options={OUTPUTS.map((key) => ({ value: key, label: t(`automation_rules.values.${key}`) }))}
          value={output}
          onValueChange={(next) => {
            if (!next) return;
            const updated: Record<string, unknown> = { ...value, output: next };
            if (next !== "channel") delete updated.channel_id;
            onChange(updated);
          }}
          disabled={disabled}
        />
        <p data-testid="agent-task-visibility" className="text-body-xs-regular text-warning-primary">
          {t(`automation_rules.agent_task.visibility.${output}`)}
        </p>
        {output === "work_item_comment" && !hasWorkItem && (
          <p className="text-body-xs-regular text-danger-primary">{t("automation_rules.agent_task.no_work_item")}</p>
        )}
        {error("output") && <p className="text-body-xs-regular text-danger-primary">{error("output")}</p>}
      </div>

      {output === "channel" && (
        <div className="flex flex-col gap-1">
          <SelectField<string>
            label={t("automation_rules.fields.channel_id")}
            size="lg"
            width="auto"
            options={channels}
            value={typeof value.channel_id === "string" ? value.channel_id : ""}
            placeholder={t("automation_rules.builder.choose")}
            onValueChange={(next) => set("channel_id", next ?? undefined)}
            disabled={disabled}
          />
          <p className="text-body-xs-regular text-tertiary">{t("automation_rules.agent_task.channel_hint")}</p>
          {error("channel_id") && <p className="text-body-xs-regular text-danger-primary">{error("channel_id")}</p>}
        </div>
      )}

      <InputField
        id={`${idPrefix}-max_minutes`}
        name="max_minutes"
        type="number"
        size="lg"
        orientation="vertical"
        label={t("automation_rules.fields.max_minutes")}
        min={1}
        max={60}
        value={typeof value.max_minutes === "number" ? String(value.max_minutes) : ""}
        disabled={disabled}
        {...(error("max_minutes") ? { error: error("max_minutes") } : {})}
        onChange={(event) => set("max_minutes", event.target.value === "" ? undefined : Number(event.target.value))}
      />
      <p className="text-body-xs-regular text-tertiary">{t("automation_rules.agent_task.owner_hint")}</p>
      {errors[""] && <p className="text-body-xs-regular text-danger-primary">{errors[""]}</p>}
    </div>
  );
}
