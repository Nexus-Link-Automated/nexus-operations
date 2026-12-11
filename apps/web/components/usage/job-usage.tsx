/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useState } from "react";
// plane imports
import { useTranslation } from "@plane/i18n";
import { UsageService } from "@plane/services";
import type { TCodingJobUsage } from "@plane/types";
// local imports
import { formatCost, formatDuration, formatTokens } from "./helpers";

const usageService = new UsageService();

type Props = {
  workspaceSlug: string;
  projectId: string;
  issueId: string;
  jobId: string;
  /** Loaded again when this changes (the job ended, or its result arrived). */
  finishedAt: string | null;
  service?: Pick<UsageService, "jobUsage">;
};

/**
 * One coding job's usage on the job panel, for the person who started it and workspace admins (the API refuses
 * anyone else, and then nothing shows): tokens, estimated cost and how long it ran; or, when the agent reported no
 * tokens, that it did not, and the time.
 */
export function CodingJobUsage({
  workspaceSlug,
  projectId,
  issueId,
  jobId,
  finishedAt,
  service = usageService,
}: Props) {
  const { t } = useTranslation();
  const [usage, setUsage] = useState<TCodingJobUsage | null>(null);

  useEffect(() => {
    let current = true;
    const load = async () => {
      let answer: TCodingJobUsage | null = null;
      try {
        answer = await service.jobUsage(workspaceSlug, projectId, issueId, jobId);
      } catch {
        // Not the starter or an admin (403), or the job is gone: nothing to show.
      }
      if (current) setUsage(answer);
    };
    void load();
    return () => {
      current = false;
    };
  }, [service, workspaceSlug, projectId, issueId, jobId, finishedAt]);

  if (!usage || !usage.tracked) return null;
  const text = usage.tokens_reported
    ? t("usage.job.summary", {
        tokens: formatTokens(usage.tokens),
        cost: formatCost(usage.cost_usd),
        duration: formatDuration(usage.duration_ms),
      })
    : t("usage.job.not_reported", { duration: formatDuration(usage.duration_ms) });
  return (
    <span
      data-testid="coding-job-usage"
      className="text-caption-sm-regular text-tertiary"
      title={usage.model ? t("usage.job.model", { model: usage.model }) : undefined}
    >
      {t("usage.job.label")}: {text}
    </span>
  );
}
