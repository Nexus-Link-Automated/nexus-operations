/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useState } from "react";
import { observer } from "mobx-react";
// plane imports
import { Badge } from "@makeplane/propel/components/badge";
import { Button } from "@makeplane/propel/components/button";
import {
  Dialog,
  DialogActions,
  DialogContent,
  DialogHeader,
  DialogHeading,
  DialogMain,
  DialogTitle,
  DialogDescription,
} from "@makeplane/propel/components/dialog";
import { Switch } from "@makeplane/propel/components/switch";
import { setToast } from "@plane/blocks/toast";
import { useTranslation } from "@plane/i18n";
import type { TSlaPolicy } from "@plane/types";
// hooks
import { useChat } from "@/hooks/store/use-chat";
import { useProject } from "@/hooks/store/use-project";
import { useSlaPolicy } from "@/hooks/store/use-sla-policy";
// local imports
import { formatDuration, slaErrorMessage } from "./helpers";
import { SlaPolicyFormDialog } from "./policy-form";

type Props = {
  workspaceSlug: string;
  /** Workspace admins manage; members read. */
  canManage: boolean;
  defaultTimezone?: string;
};

type TOpen = { kind: "form"; policy?: TSlaPolicy } | { kind: "delete"; policy: TSlaPolicy } | null;

/** What a policy applies to, in words: "Urgent, High · 2 projects · Tier: Gold" or "Every request". */
const matchSummary = (t: (key: string, params?: Record<string, unknown>) => string, policy: TSlaPolicy) => {
  const parts: string[] = [];
  const match = policy.match ?? {};
  if (match.priorities?.length) parts.push(match.priorities.map((p) => t(`sla.priority.${p}`)).join(", "));
  if (match.project_ids?.length) parts.push(t("sla.list.projects", { count: match.project_ids.length }));
  if (match.customer_ids?.length) parts.push(t("sla.list.customers", { count: match.customer_ids.length }));
  for (const condition of match.customer_properties ?? []) parts.push(condition.values.join(" / "));
  return parts.length ? parts.join(" · ") : t("sla.list.every_request");
};

const targetSummary = (t: (key: string, params?: Record<string, unknown>) => string, policy: TSlaPolicy) =>
  [
    policy.first_response_minutes
      ? `${t("sla.metric.first_response")} ${formatDuration(policy.first_response_minutes * 60)}`
      : "",
    policy.resolution_minutes ? `${t("sla.metric.resolution")} ${formatDuration(policy.resolution_minutes * 60)}` : "",
    policy.use_business_hours ? t("sla.list.business_hours", { timezone: policy.timezone }) : t("sla.list.always"),
  ]
    .filter(Boolean)
    .join(" · ");

/**
 * The workspace's SLA policies in the order they are tried (the first that matches a customer request applies):
 * each with its targets, what it applies to and a switch. Admins add, change, reorder and delete them; members read.
 */
export const SlaPoliciesSection = observer(function SlaPoliciesSection({
  workspaceSlug,
  canManage,
  defaultTimezone,
}: Props) {
  const { t } = useTranslation();
  const { getPolicies, fetchPolicies, setEnabled, movePolicy, deletePolicy } = useSlaPolicy();
  const { workspaceProjectIds, getProjectById } = useProject();
  const { joinedChannels, browsableChannels } = useChat();
  const [loadError, setLoadError] = useState<string | undefined>();
  const [open, setOpen] = useState<TOpen>(null);
  const [busy, setBusy] = useState(false);
  const policies = getPolicies(workspaceSlug);

  useEffect(() => {
    setLoadError(undefined);
    fetchPolicies(workspaceSlug).catch((caught) => setLoadError(slaErrorMessage(t, caught)));
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- reload when the workspace changes
  }, [workspaceSlug]);

  const fail = (title: string, caught: unknown) =>
    setToast({ type: "error", title: t(title), message: slaErrorMessage(t, caught) });

  const projects = (workspaceProjectIds ?? []).map((id) => ({ value: id, label: getProjectById(id)?.name ?? id }));
  const channels = [...(joinedChannels ?? []), ...(browsableChannels ?? [])]
    .filter((channel) => channel.name)
    .map((channel) => ({ value: channel.id, label: `#${channel.name}` }));

  const confirmDelete = async (policy: TSlaPolicy) => {
    setBusy(true);
    try {
      await deletePolicy(workspaceSlug, policy.id);
      setToast({ type: "success", title: t("sla.toasts.deleted") });
      setOpen(null);
    } catch (caught) {
      fail("sla.toasts.delete_failed", caught);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="flex w-full flex-col gap-4" aria-labelledby="sla-policies-heading">
      <div className="flex items-center justify-between gap-4">
        <div className="flex flex-col gap-1">
          <h3 id="sla-policies-heading" className="text-h6-medium text-primary">
            {t("sla.list.title")}
          </h3>
          <p className="text-body-xs-regular text-tertiary">{t("sla.list.description")}</p>
        </div>
        {canManage && (
          <Button
            variant="primary"
            size="md"
            stretch="auto"
            label={t("sla.list.new_policy")}
            onClick={() => setOpen({ kind: "form" })}
          />
        )}
      </div>

      {loadError && (
        <p role="alert" className="text-body-xs-regular text-danger-primary">
          {loadError}
        </p>
      )}
      {!policies && !loadError && <p className="text-body-xs-regular text-tertiary">{t("sla.list.loading")}</p>}
      {policies?.length === 0 && (
        <div className="rounded-md border border-dashed border-subtle p-6 text-center">
          <p className="text-body-sm-medium text-primary">{t("sla.list.empty_title")}</p>
          <p className="text-body-xs-regular text-tertiary">
            {t(canManage ? "sla.list.empty_admin" : "sla.list.empty_member")}
          </p>
        </div>
      )}

      {!!policies?.length && (
        <ol className="flex flex-col divide-y divide-subtle rounded-md border border-subtle">
          {policies.map((policy, index) => (
            <li
              key={policy.id}
              data-testid="sla-policy"
              className="flex flex-wrap items-center justify-between gap-3 p-3"
            >
              <div className="flex min-w-0 flex-col gap-1">
                <span className="flex items-center gap-2">
                  <span className="text-caption-sm-regular text-tertiary">{index + 1}.</span>
                  <span className="truncate text-body-sm-medium text-primary">{policy.name}</span>
                  {!policy.enabled && <Badge size="sm" variant="neutral" label={t("sla.list.off")} />}
                </span>
                <span className="text-body-xs-regular text-tertiary">{targetSummary(t, policy)}</span>
                <span className="text-body-xs-regular text-tertiary">{matchSummary(t, policy)}</span>
              </div>
              <div className="flex items-center gap-2">
                {canManage && (
                  <>
                    <Button
                      variant="secondary"
                      size="sm"
                      stretch="auto"
                      label={t("sla.list.move_up")}
                      disabled={index === 0}
                      onClick={() =>
                        void movePolicy(workspaceSlug, policy.id, -1).catch((caught) =>
                          fail("sla.toasts.reorder_failed", caught)
                        )
                      }
                    />
                    <Button
                      variant="secondary"
                      size="sm"
                      stretch="auto"
                      label={t("sla.list.move_down")}
                      disabled={index === policies.length - 1}
                      onClick={() =>
                        void movePolicy(workspaceSlug, policy.id, 1).catch((caught) =>
                          fail("sla.toasts.reorder_failed", caught)
                        )
                      }
                    />
                    <Button
                      variant="secondary"
                      size="sm"
                      stretch="auto"
                      label={t("sla.list.edit")}
                      onClick={() => setOpen({ kind: "form", policy })}
                    />
                    <Button
                      variant="secondary"
                      size="sm"
                      stretch="auto"
                      label={t("sla.list.delete")}
                      onClick={() => setOpen({ kind: "delete", policy })}
                    />
                  </>
                )}
                <Switch
                  size="md"
                  checked={policy.enabled}
                  disabled={!canManage}
                  onCheckedChange={(checked) =>
                    void setEnabled(workspaceSlug, policy.id, checked).catch((caught) =>
                      fail("sla.toasts.save_failed", caught)
                    )
                  }
                  aria-label={t("sla.list.enabled", { name: policy.name })}
                />
              </div>
            </li>
          ))}
        </ol>
      )}

      {open?.kind === "form" && (
        <SlaPolicyFormDialog
          workspaceSlug={workspaceSlug}
          projects={projects}
          channels={channels}
          {...(open.policy ? { policy: open.policy } : {})}
          {...(defaultTimezone ? { defaultTimezone } : {})}
          onClose={() => setOpen(null)}
        />
      )}
      {open?.kind === "delete" && (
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
                  <DialogTitle>{t("sla.delete_dialog.title", { name: open.policy.name })}</DialogTitle>
                  <DialogDescription>{t("sla.delete_dialog.description")}</DialogDescription>
                </DialogHeading>
              </DialogHeader>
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
              <Button
                variant="danger"
                size="md"
                stretch="auto"
                loading={busy}
                label={t("sla.delete_dialog.confirm")}
                onClick={() => void confirmDelete(open.policy)}
              />
            </DialogActions>
          </DialogContent>
        </Dialog>
      )}
    </section>
  );
});
