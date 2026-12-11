/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { observer } from "mobx-react";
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
import { InputField } from "@makeplane/propel/components/input-field";
import { Switch } from "@makeplane/propel/components/switch";
import { Tooltip } from "@makeplane/propel/components/tooltip";
import { setToast } from "@plane/blocks/toast";
import { useTranslation } from "@plane/i18n";
import type { TAutomationScope } from "@plane/services";
import type { TAutomationDryRun, TAutomationRule, TAutomationTypes } from "@plane/types";
// hooks
import { useAutomationRule } from "@/hooks/store/use-automation-rule";
import { useChat } from "@/hooks/store/use-chat";
import { useIssueDetail } from "@/hooks/store/use-issue-detail";
import { useLabel } from "@/hooks/store/use-label";
import { useMember } from "@/hooks/store/use-member";
import { useProject } from "@/hooks/store/use-project";
import { useProjectState } from "@/hooks/store/use-project-state";
import { useUser } from "@/hooks/store/user";
// local imports
import type { TPickerOptions } from "./config-form";
import { AutomationDryRunResult } from "./dry-run-result";
import {
  actionNeedsWorkItem,
  AutomationInputError,
  automationErrorMessage,
  canRunByHand,
  isUuid,
  labelOr,
  parseWorkItemKey,
  ruleActsAsOwner,
  RUN_STATUS_VARIANT,
} from "./helpers";
import { AutomationRuleBuilder } from "./rule-builder";
import { AutomationRunHistory } from "./run-history";
import { useAutomationAccess } from "./use-automation-access";

type Props = {
  workspaceSlug: string;
  /** The project whose rules to show; null for the workspace's rules. */
  projectId: string | null;
};

type TOpen =
  | { kind: "builder"; rule?: TAutomationRule }
  | { kind: "history"; rule: TAutomationRule }
  | { kind: "run"; rule: TAutomationRule }
  | { kind: "delete"; rule: TAutomationRule }
  | null;

/** Whether a rule needs a work item to run by hand: an action needs one before any action makes one. */
const needsWorkItem = (rule: TAutomationRule, types: TAutomationTypes | undefined) => {
  for (const action of rule.actions) {
    const info = types?.actions.find((item) => item.key === action.type);
    if (info?.provides_work_item) return false;
    if (actionNeedsWorkItem(info, action.config)) return true;
  }
  return false;
};

/**
 * The project's (or workspace's) automation rules: each with its trigger, its last run and a switch; members see
 * them, read their history, and run or test them; admins create, change and delete them.
 */
export const AutomationRulesSection = observer(function AutomationRulesSection({ workspaceSlug, projectId }: Props) {
  const { t } = useTranslation();
  const scope: TAutomationScope = useMemo(() => ({ workspaceSlug, projectId }), [workspaceSlug, projectId]);
  const { getRules, fetchRules, getTypes, fetchTypes, setEnabled, deleteRule, runRule, testRule } = useAutomationRule();
  const { canView, canManage } = useAutomationAccess(workspaceSlug, projectId);
  const { data: currentUser } = useUser();
  // A rule that starts a coding job or calls a webhook runs by hand only for its owner and admins (the API refuses
  // others with RULE_RUN_NOT_ALLOWED); everyone who sees it can still dry-run it.
  const mayRun = (rule: TAutomationRule) => canRunByHand(rule, types, { canManage, userId: currentUser?.id });
  const [loadError, setLoadError] = useState<string | undefined>();
  const [open, setOpen] = useState<TOpen>(null);
  const [runItem, setRunItem] = useState("");
  const [busy, setBusy] = useState(false);
  const [dryRun, setDryRun] = useState<TAutomationDryRun | null>(null);
  // pickers
  const { getProjectStates, fetchProjectStates } = useProjectState();
  const { getProjectLabels, fetchProjectLabels } = useLabel();
  const {
    getUserDetails,
    project: { getProjectMemberIds, fetchProjectMembers },
    workspace: { workspaceMemberIds },
  } = useMember();
  const { joinedChannels, browsableChannels } = useChat();
  const { workspaceProjectIds, getProjectById } = useProject();
  const { fetchIssueWithIdentifier } = useIssueDetail();

  const rules = getRules(scope);
  const types = getTypes(workspaceSlug);

  useEffect(() => {
    if (!canView) return;
    setLoadError(undefined);
    Promise.all([fetchRules(scope), fetchTypes(workspaceSlug)]).catch((caught) =>
      setLoadError(automationErrorMessage(t, caught))
    );
    if (projectId) {
      fetchProjectStates(workspaceSlug, projectId).catch(() => undefined);
      fetchProjectLabels(workspaceSlug, projectId).catch(() => undefined);
      fetchProjectMembers(workspaceSlug, projectId).catch(() => undefined);
    }
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- reload when the scope or access changes
  }, [workspaceSlug, projectId, canView]);

  const userOption = (id: string) => ({ value: id, label: getUserDetails(id)?.display_name ?? id });
  const options: TPickerOptions = {
    states: (projectId ? (getProjectStates(projectId) ?? []) : []).map((state) => ({
      value: state.id,
      label: state.name,
    })),
    labels: (projectId ? (getProjectLabels(projectId) ?? []) : []).map((label) => ({
      value: label.id,
      label: label.name,
    })),
    members: (projectId ? (getProjectMemberIds(projectId, false) ?? []) : []).map(userOption),
    workspaceMembers: (workspaceMemberIds ?? []).map(userOption),
    channels: [...(joinedChannels ?? []), ...(browsableChannels ?? [])].map((channel) => ({
      value: channel.id,
      label: `#${channel.name}`,
    })),
    projects: (workspaceProjectIds ?? []).map((id) => ({ value: id, label: getProjectById(id)?.name ?? id })),
  };

  const resolveWorkItem = useCallback(
    async (text: string) => {
      if (isUuid(text)) return text.trim();
      const key = parseWorkItemKey(text);
      if (!key) throw new AutomationInputError(t("automation_rules.errors.work_item_key"));
      const issue = await fetchIssueWithIdentifier(workspaceSlug, key[0], key[1]).catch(() => null);
      if (!issue?.id) throw new AutomationInputError(t("automation_rules.errors.work_item_not_found"));
      return issue.id;
    },
    [fetchIssueWithIdentifier, workspaceSlug, t]
  );

  const toggle = async (rule: TAutomationRule, enabled: boolean) => {
    try {
      await setEnabled(scope, rule.id, enabled);
    } catch (caught) {
      setToast({
        type: "error",
        title: t("automation_rules.toasts.save_failed"),
        message: automationErrorMessage(t, caught),
      });
    }
  };

  const confirmDelete = async (rule: TAutomationRule) => {
    setBusy(true);
    try {
      await deleteRule(scope, rule.id);
      setToast({ type: "success", title: t("automation_rules.toasts.deleted") });
      setOpen(null);
    } catch (caught) {
      setToast({
        type: "error",
        title: t("automation_rules.toasts.delete_failed"),
        message: automationErrorMessage(t, caught),
      });
    } finally {
      setBusy(false);
    }
  };

  const confirmRun = async (rule: TAutomationRule) => {
    setBusy(true);
    try {
      const workItemId = runItem.trim() ? await resolveWorkItem(runItem) : null;
      await runRule(scope, rule.id, workItemId);
      setToast({ type: "success", title: t("automation_rules.toasts.run_queued") });
      setOpen({ kind: "history", rule });
      setRunItem("");
    } catch (caught) {
      setToast({
        type: "error",
        title: t("automation_rules.toasts.run_failed"),
        message: automationErrorMessage(t, caught),
      });
    } finally {
      setBusy(false);
    }
  };

  /** Dry run of the saved rule on the work item typed in (or none): members and admins. Changes nothing. */
  const confirmTest = async (rule: TAutomationRule) => {
    setBusy(true);
    setDryRun(null);
    try {
      const workItemId = runItem.trim() ? await resolveWorkItem(runItem) : null;
      setDryRun(await testRule(scope, rule.id, workItemId));
    } catch (caught) {
      setToast({
        type: "error",
        title: t("automation_rules.toasts.test_failed"),
        message: automationErrorMessage(t, caught),
      });
    } finally {
      setBusy(false);
    }
  };

  const openDialog = (next: TOpen) => {
    setDryRun(null);
    setOpen(next);
  };

  if (!canView) return null;

  const triggerLabel = (rule: TAutomationRule) =>
    labelOr(
      t,
      `automation_rules.triggers.${rule.trigger_type}`,
      types?.triggers.find((item) => item.key === rule.trigger_type)?.label ?? rule.trigger_type
    );

  return (
    <section className="flex w-full flex-col gap-4" aria-labelledby="automation-rules-heading">
      <div className="flex items-center justify-between gap-4">
        <div className="flex flex-col gap-1">
          <h3 id="automation-rules-heading" className="text-h6-medium text-primary">
            {t("automation_rules.title")}
          </h3>
          <p className="text-body-xs-regular text-tertiary">{t("automation_rules.description")}</p>
        </div>
        {canManage && (
          <Button
            variant="primary"
            size="md"
            stretch="auto"
            label={t("automation_rules.new_rule")}
            disabled={!types}
            onClick={() => setOpen({ kind: "builder" })}
          />
        )}
      </div>

      {loadError && (
        <p role="alert" className="text-body-xs-regular text-danger-primary">
          {loadError}
        </p>
      )}
      {!rules && !loadError && <p className="text-body-xs-regular text-tertiary">{t("automation_rules.loading")}</p>}
      {rules?.length === 0 && (
        <div className="rounded-md border border-dashed border-subtle p-6 text-center">
          <p className="text-body-sm-medium text-primary">{t("automation_rules.empty.title")}</p>
          <p className="text-body-xs-regular text-tertiary">
            {t(canManage ? "automation_rules.empty.admin" : "automation_rules.empty.member")}
          </p>
        </div>
      )}

      <ul className="flex flex-col divide-y divide-subtle rounded-md border border-subtle">
        {rules?.map((rule) => (
          <li
            key={rule.id}
            data-testid="automation-rule"
            className="flex flex-wrap items-center justify-between gap-3 p-3"
          >
            <div className="flex min-w-0 flex-col gap-1">
              <span className="truncate text-body-sm-medium text-primary">{rule.name}</span>
              <span className="text-body-xs-regular text-tertiary">
                {triggerLabel(rule)} · {t("automation_rules.action_count", { count: rule.actions.length })}
                {ruleActsAsOwner(rule, types) &&
                  rule.owner_name &&
                  ` · ${t("automation_rules.runs_as", { name: rule.owner_name })}`}
                {rule.rate_limited_count > 0 &&
                  ` · ${t("automation_rules.rate_limited", { count: rule.rate_limited_count })}`}
              </span>
            </div>
            <div className="flex items-center gap-2">
              {rule.last_run && (
                <Badge
                  size="sm"
                  variant={RUN_STATUS_VARIANT[rule.last_run.status] ?? "neutral"}
                  label={t(`automation_rules.run_status.${rule.last_run.status}`)}
                />
              )}
              <Button
                variant="secondary"
                size="sm"
                stretch="auto"
                label={t("automation_rules.history_button")}
                onClick={() => openDialog({ kind: "history", rule })}
              />
              {mayRun(rule) ? (
                <Button
                  variant="secondary"
                  size="sm"
                  stretch="auto"
                  label={t("automation_rules.run_button")}
                  onClick={() => openDialog({ kind: "run", rule })}
                />
              ) : (
                <Tooltip label={t("automation_rules.errors.RULE_RUN_NOT_ALLOWED")}>
                  <Button
                    variant="secondary"
                    size="sm"
                    stretch="auto"
                    label={t("automation_rules.test_button")}
                    onClick={() => openDialog({ kind: "run", rule })}
                  />
                </Tooltip>
              )}
              {canManage && (
                <>
                  <Button
                    variant="secondary"
                    size="sm"
                    stretch="auto"
                    label={t("automation_rules.edit_button")}
                    disabled={!types}
                    onClick={() => setOpen({ kind: "builder", rule })}
                  />
                  <Button
                    variant="secondary"
                    size="sm"
                    stretch="auto"
                    label={t("automation_rules.delete_button")}
                    onClick={() => setOpen({ kind: "delete", rule })}
                  />
                </>
              )}
              <Switch
                size="md"
                checked={rule.enabled}
                disabled={!canManage}
                onCheckedChange={(checked) => void toggle(rule, checked)}
                aria-label={t("automation_rules.enabled", { name: rule.name })}
              />
            </div>
          </li>
        ))}
      </ul>

      {open?.kind === "builder" && types && (
        <AutomationRuleBuilder
          scope={scope}
          types={types}
          options={options}
          {...(open.rule ? { rule: open.rule } : {})}
          {...(currentUser?.id ? { currentUserId: currentUser.id } : {})}
          resolveWorkItem={resolveWorkItem}
          onClose={() => setOpen(null)}
        />
      )}
      {open?.kind === "history" && (
        <AutomationRunHistory scope={scope} rule={open.rule} onClose={() => setOpen(null)} />
      )}
      {(open?.kind === "run" || open?.kind === "delete") && (
        <Dialog
          open
          onOpenChange={(isOpen) => {
            if (!isOpen && !busy) setOpen(null);
          }}
        >
          <DialogContent size="sm">
            <DialogMain>
              <DialogHeader>
                <DialogHeading>
                  <DialogTitle>
                    {t(
                      open.kind === "delete"
                        ? "automation_rules.delete_dialog.title"
                        : mayRun(open.rule)
                          ? "automation_rules.run_dialog.title"
                          : "automation_rules.run_dialog.test_title",
                      {
                        name: open.rule.name,
                      }
                    )}
                  </DialogTitle>
                  <DialogDescription>
                    {t(
                      open.kind === "run"
                        ? "automation_rules.run_dialog.description"
                        : "automation_rules.delete_dialog.description"
                    )}
                  </DialogDescription>
                </DialogHeading>
              </DialogHeader>
              {open.kind === "run" && (
                <DialogBody>
                  <InputField
                    id="automation-run-work-item"
                    name="work_item"
                    size="lg"
                    orientation="vertical"
                    label={t(
                      needsWorkItem(open.rule, types)
                        ? "automation_rules.run_dialog.work_item_required"
                        : "automation_rules.run_dialog.work_item_optional"
                    )}
                    placeholder="APP-12"
                    value={runItem}
                    disabled={busy}
                    onChange={(event) => setRunItem(event.target.value)}
                  />
                  {!mayRun(open.rule) && (
                    <p data-testid="run-not-allowed" className="mt-2 text-body-xs-regular text-tertiary">
                      {t("automation_rules.errors.RULE_RUN_NOT_ALLOWED")}
                    </p>
                  )}
                  {dryRun && (
                    <div className="mt-3">
                      <AutomationDryRunResult result={dryRun} />
                    </div>
                  )}
                </DialogBody>
              )}
            </DialogMain>
            <DialogActions>
              <Button
                variant="secondary"
                size="md"
                stretch="auto"
                label={t("common.cancel")}
                disabled={busy}
                onClick={() => setOpen(null)}
              />
              {open.kind === "run" && (
                <Button
                  variant="secondary"
                  size="md"
                  stretch="auto"
                  label={t("automation_rules.run_dialog.test")}
                  disabled={busy}
                  onClick={() => void confirmTest(open.rule)}
                />
              )}
              {(open.kind === "delete" || mayRun(open.rule)) && (
                <Button
                  variant={open.kind === "run" ? "primary" : "danger"}
                  size="md"
                  stretch="auto"
                  loading={busy}
                  disabled={busy || (open.kind === "run" && needsWorkItem(open.rule, types) && !runItem.trim())}
                  label={t(
                    open.kind === "run"
                      ? "automation_rules.run_dialog.confirm"
                      : "automation_rules.delete_dialog.confirm"
                  )}
                  onClick={() => void (open.kind === "run" ? confirmRun(open.rule) : confirmDelete(open.rule))}
                />
              )}
            </DialogActions>
          </DialogContent>
        </Dialog>
      )}
    </section>
  );
});
