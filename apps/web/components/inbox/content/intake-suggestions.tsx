/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useCallback, useEffect, useState } from "react";
import { observer } from "mobx-react";
import { Button } from "@makeplane/propel/components/button";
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
  onApplied,
}: Props) {
  const { t } = useTranslation();
  const { getSuggestions, fetchSuggestions, refreshSuggestions, decideSuggestion } = useInboundChannel();
  const [hidden, setHidden] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [asked, setAsked] = useState(false);
  const data = getSuggestions(workItemId);

  const load = useCallback(() => {
    fetchSuggestions(workspaceSlug, projectId, workItemId)
      .then(() => setHidden(false))
      .catch((error: unknown) => {
        // Guests, or an item that is not in intake: nothing to show.
        if (error instanceof InboundServiceError && [403, 404].includes(error.status)) setHidden(true);
      });
  }, [fetchSuggestions, workspaceSlug, projectId, workItemId]);

  useEffect(() => {
    load();
  }, [load]);

  if (hidden || !data || (!data.ai_available && data.results.length === 0)) return null;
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
      setToast({ type: "error", title: t("intake_suggestions.failed"), message: inboundErrorMessage(t, error) });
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
      setToast({ type: "error", title: t("intake_suggestions.failed"), message: inboundErrorMessage(t, error) });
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
                    <Button
                      stretch="auto"
                      variant="primary"
                      size="sm"
                      label={t("intake_suggestions.apply")}
                      disabled={busyId !== null}
                      onClick={() => void decide(suggestion, "apply")}
                    />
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
              {/* The model's reason is untrusted text: rendered as text, never as HTML. */}
              {suggestion.reason && <p className="text-body-xs-regular text-tertiary">{suggestion.reason}</p>}
            </li>
          ))}
        </ul>
      )}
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
