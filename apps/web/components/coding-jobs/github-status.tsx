/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useCallback, useEffect, useState } from "react";
import { observer } from "mobx-react";
// plane imports
import { Button } from "@makeplane/propel/components/button";
import { useTranslation } from "@plane/i18n";
import type { TCodingGitHubDelivery } from "@plane/types";
// hooks
import { useCodingJob } from "@/hooks/store/use-coding-job";

type Props = {
  workspaceSlug: string;
  projectId: string;
  /** Changes when the saved settings change, so the status is read again. */
  version: string;
};

const PERMISSION_LABELS: Record<string, string> = {
  checks: "Checks: Read",
  pull_requests: "Pull requests: Read",
  issues: "Issues: Read and write",
};

function DeliveryLine({ label, delivery }: { label: string; delivery: TCodingGitHubDelivery | null }) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-body-xs-medium text-secondary">{label}</span>
      <span className="text-body-xs-regular break-words text-tertiary">
        {delivery
          ? t("coding_jobs.github_status.delivery", {
              event: [delivery.event, delivery.action].filter(Boolean).join(" "),
              time: new Date(delivery.received_at).toLocaleString(),
              status: t(`coding_jobs.github_status.delivery_status.${delivery.status}`),
              result: delivery.result || "-",
            })
          : t("coding_jobs.github_status.none")}
      </span>
    </div>
  );
}

/**
 * The GitHub webhook's status for project admins: whether the CRM takes deliveries, the latest delivery from the
 * repository and the latest one that acted on this project, and any App permission the chosen settings lack.
 */
export const CodingGitHubStatus = observer(function CodingGitHubStatus({ workspaceSlug, projectId, version }: Props) {
  const { t } = useTranslation();
  const { getGitHubStatus, fetchGitHubStatus } = useCodingJob();
  const [state, setState] = useState<"loading" | "loaded" | "failed">("loading");
  const status = getGitHubStatus(projectId);

  const load = useCallback(
    (isCurrent: () => boolean = () => true) => {
      setState("loading");
      fetchGitHubStatus(workspaceSlug, projectId)
        .then(() => isCurrent() && setState("loaded"))
        .catch(() => isCurrent() && setState("failed"));
    },
    [fetchGitHubStatus, workspaceSlug, projectId]
  );

  useEffect(() => {
    if (!workspaceSlug || !projectId) return;
    let current = true;
    load(() => current);
    return () => {
      current = false;
    };
  }, [load, workspaceSlug, projectId, version]);

  const problems = status
    ? Object.entries(status.permissions).filter(([, permission]) => permission && permission.status !== "ok")
    : [];

  return (
    <section
      data-testid="coding-github-status"
      aria-label={t("coding_jobs.github_status.title")}
      aria-busy={state === "loading"}
      className="flex flex-col gap-2 rounded-md border border-subtle px-4 py-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-body-sm-medium text-primary">{t("coding_jobs.github_status.title")}</h4>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          stretch="auto"
          label={t("coding_jobs.github_status.refresh")}
          disabled={state === "loading"}
          onClick={() => load()}
        />
      </div>
      {state === "loading" && !status && (
        <p className="text-body-xs-regular text-tertiary" aria-live="polite">
          {t("coding_jobs.github_status.loading")}
        </p>
      )}
      {state === "failed" && (
        <p role="alert" className="text-body-xs-regular text-danger-primary">
          {t("coding_jobs.github_status.load_failed")}
        </p>
      )}
      {status && state !== "failed" && (
        <>
          {!status.webhook_configured && (
            <p role="alert" className="text-body-xs-regular text-danger-primary">
              {t("coding_jobs.github_status.not_configured")}
            </p>
          )}
          <p className="text-body-xs-regular break-all text-secondary">
            {t("coding_jobs.github_status.url")} <code>{status.webhook_url}</code>
          </p>
          <p className="text-body-xs-regular text-tertiary">
            {t("coding_jobs.github_status.events", { events: status.events.join(", ") })}
          </p>
          <DeliveryLine label={t("coding_jobs.github_status.last_delivery")} delivery={status.last_delivery} />
          <DeliveryLine
            label={t("coding_jobs.github_status.last_project_delivery")}
            delivery={status.last_project_delivery}
          />
          {problems.map(([name, permission]) => (
            <p key={name} role="alert" className="text-body-xs-regular break-words text-danger-primary">
              {permission?.status === "missing"
                ? t("coding_jobs.github_status.permission_missing", { permission: PERMISSION_LABELS[name] ?? name })
                : t("coding_jobs.github_status.permission_unknown", {
                    permission: PERMISSION_LABELS[name] ?? name,
                    reason: permission?.message ?? "",
                  })}
            </p>
          ))}
        </>
      )}
    </section>
  );
});
