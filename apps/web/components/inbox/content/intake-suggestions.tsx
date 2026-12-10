/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useCallback, useEffect, useState } from "react";
import { observer } from "mobx-react";
import { Button } from "@makeplane/propel/components/button";
import { Tooltip } from "@makeplane/propel/components/tooltip";
import { ConfirmDialog } from "@plane/blocks/dialog";
import { setToast } from "@plane/blocks/toast";
import { useTranslation } from "@plane/i18n";
import { InboundServiceError } from "@plane/services";
import type { TIntakeSuggestion } from "@plane/types";
// hooks
import { useInboundChannel } from "@/hooks/store/use-inbound-channel";
import { inboundErrorMessage } from "@/components/inbound-channels/helpers";

type Props = {
  workspaceSlug: string;
  projectId: string;
  workItemId: string;
  /** Members and admins decide; anyone else only reads (the API refuses guests). */
  canDecide: boolean;
  /** Project admins (and workspace admins in the project) may also mark the item a duplicate, which closes it. */
  isAdmin?: boolean;
  /** Called after a suggestion changed the work item, so the page can show its new labels, priority or status. */
  onApplied?: () => void;
};

function SuggestionText({ suggestion }: { suggestion: TIntakeSuggestion }) {
  const { t } = useTranslation();
  if (suggestion.kind === "label" && suggestion.label)
    return (
      <span className="flex items-center gap-1.5">
        <span className="size-2 rounded-full" style={{ backgroundColor: suggestion.label.color || "#999" }} />
        {t("intake_suggestions.label", { name: suggestion.label.name })}
      </span>
    );
  if (suggestion.kind === "priority" && suggestion.priority)
    return (
      <span>
        {t("intake_suggestions.priority", { priority: t(`intake_suggestions.priorities.${suggestion.priority}`) })}
      </span>
    );
  if (suggestion.kind === "duplicate" && suggestion.duplicate_of)
    return (
      <span>
        {t("intake_suggestions.duplicate", {
          key: `${suggestion.duplicate_of.project_identifier}-${suggestion.duplicate_of.sequence_id}`,
          name: suggestion.duplicate_of.name,
        })}
      </span>
    );
  return null;
}

/**
 * AI triage on an intake item: suggested labels, priority and possible duplicates, each applied or dismissed by a
 * person. Shown only when the instance has an AI provider or the item already has suggestions.
 */
export const IntakeSuggestions = observer(function IntakeSuggestions({
  workspaceSlug,
  projectId,
  workItemId,
  canDecide,
  isAdmin = false,
  onApplied,
}: Props) {
  const { t } = useTranslation();
  const { getSuggestions, fetchSuggestions, refreshSuggestions, decideSuggestion } = useInboundChannel();
  const [hidden, setHidden] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [asked, setAsked] = useState(false);
  // Marking a duplicate closes the intake item, so it is confirmed first.
  const [confirmDuplicate, setConfirmDuplicate] = useState<TIntakeSuggestion | null>(null);
  const data = getSuggestions(workItemId);

  const load = useCallback(() => {
    fetchSuggestions(workspaceSlug, projectId, workItemId)
      .then(() => {
        setHidden(false);
        setLoadFailed(false);
      })
      .catch((error: unknown) => {
        // Guests, or an item that is not in intake: nothing to show.
        if (error instanceof InboundServiceError && [403, 404].includes(error.status)) setHidden(true);
        else setLoadFailed(true);
      });
  }, [fetchSuggestions, workspaceSlug, projectId, workItemId]);

  useEffect(() => {
    load();
  }, [load]);

  if (hidden) return null;
  if (!data && loadFailed)
    return (
      <div
        data-testid="intake-suggestions-error"
        className="flex items-center justify-between gap-2 rounded-lg border border-subtle bg-layer-1 p-3"
      >
        <p role="alert" className="text-body-xs-regular text-tertiary">
          {t("intake_suggestions.load_failed")}
        </p>
        <Button stretch="auto" variant="ghost" size="sm" label={t("intake_suggestions.retry")} onClick={load} />
      </div>
    );
  if (!data || (!data.ai_available && data.results.length === 0)) return null;
  const open = data.results.filter((suggestion) => suggestion.status === "open");
  const decided = data.results.filter((suggestion) => suggestion.status !== "open");

  const decide = async (suggestion: TIntakeSuggestion, decision: "apply" | "dismiss") => {
    setBusyId(suggestion.id);
    try {
      await decideSuggestion(workspaceSlug, projectId, workItemId, suggestion.id, decision);
      if (decision === "apply") {
        setToast({ type: "success", title: t("intake_suggestions.applied") });
        onApplied?.();
      }
    } catch (error) {
      const adminOnly = error instanceof InboundServiceError && error.code === "ADMIN_ONLY";
      setToast({
        type: "error",
        title: t("intake_suggestions.failed"),
        message: adminOnly ? t("intake_suggestions.admin_only") : inboundErrorMessage(t, error),
      });
      load();
    } finally {
      setBusyId(null);
    }
  };

  const askAgain = async () => {
    try {
      await refreshSuggestions(workspaceSlug, projectId, workItemId);
      setAsked(true);
      setToast({ type: "success", title: t("intake_suggestions.asked") });
    } catch (error) {
      // The project's hourly AI budget is used up: say so plainly, it is not a fault.
      const budget = error instanceof InboundServiceError && error.code === "AI_BUDGET_USED";
      setToast({
        type: "error",
        title: budget ? t("intake_suggestions.budget_used_title") : t("intake_suggestions.failed"),
        message: budget ? t("intake_suggestions.budget_used") : inboundErrorMessage(t, error),
      });
    }
  };

  return (
    <section
      data-testid="intake-suggestions"
      className="flex flex-col gap-2 rounded-lg border border-subtle bg-layer-1 p-3"
      aria-label={t("intake_suggestions.title")}
    >
      <div className="flex items-center justify-between gap-2">
        <h4 className="text-body-sm-medium text-primary">{t("intake_suggestions.title")}</h4>
        {canDecide && data.ai_available && (
          <Button
            stretch="auto"
            variant="ghost"
            size="sm"
            label={asked ? t("intake_suggestions.refresh") : t("intake_suggestions.ask_again")}
            onClick={() => (asked ? load() : void askAgain())}
          />
        )}
      </div>
      {open.length === 0 ? (
        <p className="text-body-xs-regular text-tertiary">{t("intake_suggestions.none")}</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {open.map((suggestion) => (
            <li key={suggestion.id} data-testid="intake-suggestion" className="flex flex-col gap-1">
              <div className="flex flex-wrap items-center justify-between gap-2 text-body-sm-regular text-primary">
                <SuggestionText suggestion={suggestion} />
                {canDecide && (
                  <div className="flex gap-1">
                    {suggestion.kind === "duplicate" && !isAdmin ? (
                      // Members may not close an intake item: the button stays visible and says why.
                      <Tooltip label={t("intake_suggestions.admin_only")}>
                        <span tabIndex={0} className="inline-flex rounded-sm" data-testid="duplicate-admin-only">
                          <Button
                            stretch="auto"
                            variant="primary"
                            size="sm"
                            label={t("intake_suggestions.apply")}
                            disabled
                            aria-describedby={`admin-only-${suggestion.id}`}
                          />
                          <span id={`admin-only-${suggestion.id}`} className="sr-only">
                            {t("intake_suggestions.admin_only")}
                          </span>
                        </span>
                      </Tooltip>
                    ) : (
                      <Button
                        stretch="auto"
                        variant="primary"
                        size="sm"
                        label={t("intake_suggestions.apply")}
                        disabled={busyId !== null}
                        onClick={() =>
                          suggestion.kind === "duplicate"
                            ? setConfirmDuplicate(suggestion)
                            : void decide(suggestion, "apply")
                        }
                      />
                    )}
                    <Button
                      stretch="auto"
                      variant="ghost"
                      size="sm"
                      label={t("intake_suggestions.dismiss")}
                      disabled={busyId !== null}
                      onClick={() => void decide(suggestion, "dismiss")}
                    />
                  </div>
                )}
              </div>
              {/*
                The model's reason comes from untrusted mail: plain text only, never HTML or markdown, and links are
                not made clickable (the API also replaces them with "[link removed]").
              */}
              {suggestion.reason && <p className="text-body-xs-regular text-tertiary">{suggestion.reason}</p>}
            </li>
          ))}
        </ul>
      )}
      <ConfirmDialog
        isOpen={confirmDuplicate !== null}
        variant="danger"
        title={t("intake_suggestions.duplicate_dialog.title")}
        content={t("intake_suggestions.duplicate_dialog.description", {
          key: confirmDuplicate?.duplicate_of
            ? `${confirmDuplicate.duplicate_of.project_identifier}-${confirmDuplicate.duplicate_of.sequence_id}`
            : "",
        })}
        isSubmitting={confirmDuplicate !== null && busyId === confirmDuplicate.id}
        primaryButtonText={{
          default: t("intake_suggestions.duplicate_dialog.confirm"),
          loading: t("intake_suggestions.duplicate_dialog.confirming"),
        }}
        secondaryButtonText={t("common.cancel")}
        handleClose={() => setConfirmDuplicate(null)}
        handleSubmit={async () => {
          if (!confirmDuplicate) return;
          await decide(confirmDuplicate, "apply");
          setConfirmDuplicate(null);
        }}
      />
      {decided.length > 0 && (
        <p className="text-body-xs-regular text-tertiary">
          {t("intake_suggestions.decided", {
            applied: decided.filter((suggestion) => suggestion.status === "applied").length,
            dismissed: decided.filter((suggestion) => suggestion.status === "dismissed").length,
          })}
        </p>
      )}
    </section>
  );
});
