/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useState } from "react";
import { observer } from "mobx-react";
import Link from "next/link";
// plane imports
import { Badge } from "@makeplane/propel/components/badge";
import { Button } from "@makeplane/propel/components/button";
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
import { useTranslation } from "@plane/i18n";
import type { TAutomationScope } from "@plane/services";
import type { TAutomationAgentTaskDetail, TAutomationRule, TAutomationRun } from "@plane/types";
import { renderFormattedDate, renderFormattedTime } from "@plane/utils";
// hooks
import { useAutomationRule } from "@/hooks/store/use-automation-rule";
// local imports
import { ConditionResultList } from "./dry-run-result";
import {
  AGENT_TASK_STATUS_VARIANT,
  agentTaskDetail,
  automationErrorMessage,
  clip,
  labelOr,
  RUN_STATUS_VARIANT,
} from "./helpers";

type Props = {
  scope: TAutomationScope;
  rule: TAutomationRule;
  onClose: () => void;
};

const when = (iso: string) => `${renderFormattedDate(iso)} ${renderFormattedTime(iso, "12-hour")}`;

/** What an agent task did: its session's state, where the answer went (a link, never the answer), or why it failed. */
export function AgentTaskOutcome({ detail }: { detail: TAutomationAgentTaskDetail }) {
  const { t } = useTranslation();
  const url = detail.output_ref?.url;
  return (
    <span data-testid="agent-task-outcome" className="flex flex-wrap items-center gap-2 text-tertiary">
      <span>{t("automation_rules.history.agent", { name: detail.agent })}</span>
      <Badge
        size="xs"
        variant={AGENT_TASK_STATUS_VARIANT[detail.status] ?? "neutral"}
        label={t(`automation_rules.agent_task.status.${detail.status}`)}
      />
      <span>{t(`automation_rules.values.${detail.output}`)}</span>
      {detail.attempts > 1 && <span>{t("automation_rules.history.attempts", { count: detail.attempts })}</span>}
      {detail.refused_tool_calls > 0 && (
        <span>{t("automation_rules.history.refused", { count: detail.refused_tool_calls })}</span>
      )}
      {url && url.startsWith("/") && !url.startsWith("//") && (
        <Link href={url} className="text-accent-primary underline">
          {t("automation_rules.history.open_answer")}
        </Link>
      )}
    </span>
  );
}

/** One run in full: what set it off, each comparison, and what each action did. */
export function AutomationRunDetail({ run }: { run: TAutomationRun }) {
  const { t } = useTranslation();
  const changes = run.event?.changes ?? [];
  return (
    <div data-testid="run-detail" className="flex flex-col gap-3 rounded-md border border-subtle p-3">
      <div className="flex flex-col gap-1">
        <span className="text-body-xs-medium text-primary">{t("automation_rules.history.event")}</span>
        <span className="text-body-xs-regular text-secondary">
          {labelOr(t, `automation_rules.events.${run.event?.kind?.replaceAll(".", "_")}`, run.event?.kind ?? "")}
          {run.depth > 0 && ` · ${t("automation_rules.history.depth", { depth: run.depth })}`}
        </span>
        {changes.map((change, index) => (
          <span key={index} className="text-body-xs-regular text-tertiary">
            {change.field}: {clip(change.old ?? "–")} → {clip(change.new ?? "–")}
          </span>
        ))}
      </div>
      <div className="flex flex-col gap-1">
        <span className="text-body-xs-medium text-primary">{t("automation_rules.history.conditions")}</span>
        <ConditionResultList results={run.condition_results ?? []} />
      </div>
      <div className="flex flex-col gap-1">
        <span className="text-body-xs-medium text-primary">{t("automation_rules.history.actions")}</span>
        {run.action_results.length === 0 && (
          <span className="text-body-xs-regular text-tertiary">{t("automation_rules.history.no_actions")}</span>
        )}
        <ol className="flex list-decimal flex-col gap-1 pl-5">
          {run.action_results.map((result) => (
            <li key={result.index} className="text-body-xs-regular text-secondary">
              <span className="flex flex-wrap items-center gap-2">
                {labelOr(t, `automation_rules.actions.${result.type}`, result.type)}
                <Badge
                  size="xs"
                  variant={
                    result.status === "succeeded" ? "success" : result.status === "failed" ? "danger" : "neutral"
                  }
                  label={t(`automation_rules.action_status.${result.status}`)}
                />
                {result.error && <span className="text-danger-primary">{clip(result.error)}</span>}
              </span>
              {(() => {
                const detail = agentTaskDetail(result);
                return detail ? <AgentTaskOutcome detail={detail} /> : null;
              })()}
            </li>
          ))}
        </ol>
      </div>
      {run.error && <p className="text-body-xs-regular text-danger-primary">{clip(run.error)}</p>}
    </div>
  );
}

/** The rule's runs, newest first; choosing one shows it in full. */
export const AutomationRunHistory = observer(function AutomationRunHistory({ scope, rule, onClose }: Props) {
  const { t } = useTranslation();
  const { getRuns, fetchRuns, fetchMoreRuns, hasMoreRuns, fetchRun } = useAutomationRule();
  const [error, setError] = useState<string | undefined>();
  const [selected, setSelected] = useState<string | null>(null);
  const [loading, setLoading] = useState<"refresh" | "more" | null>(null);
  const runs = getRuns(rule.id);

  const load = (kind: "refresh" | "more") => {
    setError(undefined);
    setLoading(kind);
    (kind === "refresh" ? fetchRuns(scope, rule.id) : fetchMoreRuns(scope, rule.id))
      .catch((caught) => setError(automationErrorMessage(t, caught)))
      .finally(() => setLoading(null));
  };

  useEffect(() => {
    load("refresh");
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- load once per rule
  }, [rule.id]);

  const open = (run: TAutomationRun) => {
    setSelected(run.id);
    fetchRun(scope, rule.id, run.id).catch((caught) => setError(automationErrorMessage(t, caught)));
  };

  const selectedRun = runs?.find((run) => run.id === selected);

  return (
    <Dialog
      open
      onOpenChange={(isOpen) => {
        if (!isOpen) onClose();
      }}
    >
      <DialogContent size="lg">
        <DialogMain>
          <DialogHeader>
            <DialogHeading>
              <DialogTitle>{t("automation_rules.history.title", { name: rule.name })}</DialogTitle>
              <DialogDescription>{t("automation_rules.history.description")}</DialogDescription>
            </DialogHeading>
          </DialogHeader>
          <DialogBody>
            <div className="flex flex-col gap-3">
              {error && (
                <p role="alert" className="text-body-xs-regular text-danger-primary">
                  {error}
                </p>
              )}
              {!runs && !error && <p className="text-body-xs-regular text-tertiary">{t("automation_rules.loading")}</p>}
              {runs && (
                <div>
                  <Button
                    variant="secondary"
                    size="sm"
                    stretch="auto"
                    label={t("automation_rules.history.refresh")}
                    loading={loading === "refresh"}
                    disabled={loading !== null}
                    onClick={() => load("refresh")}
                  />
                </div>
              )}
              {runs?.length === 0 && (
                <p className="text-body-xs-regular text-tertiary">{t("automation_rules.history.empty")}</p>
              )}
              <ul className="flex flex-col gap-1">
                {runs?.map((run) => (
                  <li key={run.id}>
                    <button
                      type="button"
                      className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1 text-left hover:bg-layer-transparent-hover"
                      aria-pressed={run.id === selected}
                      onClick={() => open(run)}
                    >
                      <span className="text-body-xs-regular text-secondary">{when(run.created_at)}</span>
                      <Badge
                        size="xs"
                        variant={RUN_STATUS_VARIANT[run.status] ?? "neutral"}
                        label={t(`automation_rules.run_status.${run.status}`)}
                      />
                    </button>
                  </li>
                ))}
              </ul>
              {runs && hasMoreRuns(rule.id) && (
                <div>
                  <Button
                    variant="secondary"
                    size="sm"
                    stretch="auto"
                    label={t("automation_rules.history.load_more")}
                    loading={loading === "more"}
                    disabled={loading !== null}
                    onClick={() => load("more")}
                  />
                </div>
              )}
              {selectedRun && <AutomationRunDetail run={selectedRun} />}
            </div>
          </DialogBody>
        </DialogMain>
        <DialogActions>
          <Button variant="secondary" size="md" stretch="auto" label={t("common.close")} onClick={onClose} />
        </DialogActions>
      </DialogContent>
    </Dialog>
  );
});
