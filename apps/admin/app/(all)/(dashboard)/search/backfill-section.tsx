/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useState } from "react";
import { Badge } from "@makeplane/propel/components/badge";
import { Button } from "@makeplane/propel/components/button";
import { setToast } from "@plane/blocks/toast";
import { useTranslation } from "@plane/i18n";
import type { TInstanceSearchBackfill, TInstanceSearchBackfillStatus } from "@plane/types";

const STATUS_VARIANTS: Record<TInstanceSearchBackfillStatus, "neutral" | "info" | "success" | "danger"> = {
  queued: "neutral",
  running: "info",
  done: "success",
  failed: "danger",
};
const KINDS = ["work_item", "comment", "page"] as const;

type Props = {
  backfill: TInstanceSearchBackfill | null;
  onStart: (rebuild: boolean) => Promise<void>;
};

/** The latest backfill run, its progress, and starting one. */
export function SearchBackfillSection({ backfill, onStart }: Props) {
  const { t } = useTranslation();
  const [starting, setStarting] = useState(false);
  const active = backfill?.status === "queued" || backfill?.status === "running";

  const start = async (rebuild: boolean) => {
    setStarting(true);
    try {
      await onStart(rebuild);
      setToast({ type: "success", title: t("workspace_search.admin.backfill.started") });
    } catch (error) {
      const running = (error as { code?: string } | undefined)?.code === "BACKFILL_RUNNING";
      setToast({
        type: "error",
        title: t(
          running ? "workspace_search.admin.backfill.running" : "workspace_search.admin.backfill.failed_to_start"
        ),
      });
    } finally {
      setStarting(false);
    }
  };

  return (
    <section className="flex flex-col gap-3" aria-labelledby="search-backfill-title">
      <div className="flex flex-col gap-1">
        <h3 id="search-backfill-title" className="text-body-md-medium text-primary">
          {t("workspace_search.admin.backfill.title")}
        </h3>
        <p className="text-body-xs-regular text-secondary">{t("workspace_search.admin.backfill.description")}</p>
      </div>
      {backfill ? (
        <div data-testid="search-backfill" className="flex flex-col gap-1">
          <div className="flex items-center gap-2">
            <Badge
              size="sm"
              variant={STATUS_VARIANTS[backfill.status]}
              label={t(`workspace_search.admin.backfill.status.${backfill.status}`)}
            />
            <span className="text-caption-md-regular text-tertiary">
              {new Date(backfill.created_at).toLocaleString()}
            </span>
          </div>
          <ul className="flex flex-col gap-0.5 text-body-xs-regular text-secondary">
            {KINDS.filter((kind) => backfill.progress[kind]).map((kind) => (
              <li key={kind}>
                {t("workspace_search.admin.backfill.progress", {
                  kind: t(`workspace_search.admin.backfill.kinds.${kind}`),
                  done: backfill.progress[kind].done,
                  total: backfill.progress[kind].total,
                })}
              </li>
            ))}
          </ul>
          {backfill.error && (
            <p role="alert" className="text-body-xs-regular text-danger-primary">
              {backfill.error}
            </p>
          )}
        </div>
      ) : (
        <p className="text-body-xs-regular text-tertiary">{t("workspace_search.admin.backfill.none")}</p>
      )}
      <div className="flex gap-2">
        <Button
          variant="primary"
          size="md"
          stretch="auto"
          disabled={active || starting}
          loading={starting}
          label={t("workspace_search.admin.backfill.start")}
          onClick={() => void start(false)}
        />
        <Button
          variant="secondary"
          size="md"
          stretch="auto"
          disabled={active || starting}
          label={t("workspace_search.admin.backfill.rebuild")}
          onClick={() => void start(true)}
        />
      </div>
    </section>
  );
}
