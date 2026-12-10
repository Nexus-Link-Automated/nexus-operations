/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

// plane imports
import { Badge } from "@makeplane/propel/components/badge";
import { useTranslation } from "@plane/i18n";
import type { TAutomationConditionResult, TAutomationDryRun } from "@plane/types";
// local imports
import { clip, labelOr } from "./helpers";

/** One comparison and whether it held, as a run or a dry run logged it. */
export function ConditionResultList({ results }: { results: TAutomationConditionResult[] }) {
  const { t } = useTranslation();
  if (results.length === 0) {
    return <p className="text-body-xs-regular text-tertiary">{t("automation_rules.results.no_conditions")}</p>;
  }
  return (
    <ul className="flex flex-col gap-1">
      {results.map((result, index) => (
        <li key={index} className="flex items-center gap-2 text-body-xs-regular text-secondary">
          <Badge
            size="xs"
            variant={result.result ? "success" : "neutral"}
            label={t(result.result ? "automation_rules.results.held" : "automation_rules.results.did_not_hold")}
          />
          <span>
            {labelOr(t, `automation_rules.condition_fields.${result.field.replaceAll(".", "_")}`, result.field)}{" "}
            {labelOr(t, `automation_rules.operators.${result.op}`, result.op)}{" "}
            {clip(JSON.stringify(result.value ?? ""))}
            {" · "}
            {t("automation_rules.results.actual", { value: clip(JSON.stringify(result.actual ?? null)) })}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** What a dry run found: whether the rule would run, each comparison, and each action's plan or problem. */
export function AutomationDryRunResult({ result }: { result: TAutomationDryRun }) {
  const { t } = useTranslation();
  return (
    <div data-testid="dry-run-result" className="flex flex-col gap-3 rounded-md border border-subtle p-3">
      <Badge
        size="sm"
        variant={result.would_run ? "success" : "warning"}
        label={t(result.would_run ? "automation_rules.results.would_run" : "automation_rules.results.would_not_run")}
      />
      <ConditionResultList results={result.condition_results} />
      <ol className="flex list-decimal flex-col gap-1 pl-5">
        {result.actions.map((action) => (
          <li key={action.index} className="text-body-xs-regular">
            {action.valid ? (
              <span className="text-secondary">{clip(action.plan)}</span>
            ) : (
              <span className="text-danger-primary">{clip(action.error)}</span>
            )}
          </li>
        ))}
      </ol>
    </div>
  );
}
