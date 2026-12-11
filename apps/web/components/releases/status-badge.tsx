/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useTranslation } from "@plane/i18n";
import type { TRelease, TReleaseLabel } from "@plane/types";
import { cn } from "@plane/utils";

const TONE: Record<string, string> = {
  unreleased: "bg-accent-subtle text-accent-primary",
  released: "bg-success-subtle text-success-primary",
  cancelled: "bg-layer-3 text-tertiary",
};

/** A release's status, plus "Latest" and "Pre-release" when they apply. */
export function ReleaseStatusBadges({
  release,
}: {
  release: Pick<TRelease, "status" | "is_latest" | "is_prerelease">;
}) {
  const { t } = useTranslation();
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      <span
        data-status={release.status}
        className={cn(
          "inline-flex rounded-sm px-1.5 py-0.5 text-caption-sm-medium",
          TONE[release.status] ?? TONE.unreleased
        )}
      >
        {t(`releases.status.${release.status}`)}
      </span>
      {release.is_latest && (
        <span className="inline-flex rounded-sm bg-success-subtle px-1.5 py-0.5 text-caption-sm-medium text-success-primary">
          {t("releases.latest")}
        </span>
      )}
      {release.is_prerelease && (
        <span className="inline-flex rounded-sm bg-warning-subtle px-1.5 py-0.5 text-caption-sm-medium text-warning-primary">
          {t("releases.prerelease")}
        </span>
      )}
    </span>
  );
}

/** The release's labels as coloured chips, in palette order. */
export function ReleaseLabelChips({ labelIds, labels }: { labelIds: string[]; labels: TReleaseLabel[] | undefined }) {
  const shown = (labels ?? []).filter((label) => labelIds.includes(label.id));
  if (shown.length === 0) return null;
  return (
    <span className="inline-flex flex-wrap gap-1">
      {shown.map((label) => (
        <span
          key={label.id}
          data-testid="release-label"
          className="inline-flex items-center gap-1 rounded-sm border border-subtle px-1.5 py-0.5 text-caption-sm-regular text-secondary"
        >
          <span className="size-2 rounded-full" style={{ backgroundColor: label.color || "#9ca3af" }} />
          {label.name}
        </span>
      ))}
    </span>
  );
}
