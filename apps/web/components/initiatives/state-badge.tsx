/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useTranslation } from "@plane/i18n";
import type { TInitiativeState } from "@plane/types";
import { cn } from "@plane/utils";

const TONE: Record<TInitiativeState, string> = {
  DRAFT: "bg-layer-3 text-secondary",
  PLANNED: "bg-accent-subtle text-accent-primary",
  ACTIVE: "bg-warning-subtle text-warning-primary",
  COMPLETED: "bg-success-subtle text-success-primary",
  CLOSED: "bg-layer-3 text-tertiary",
};

/** An initiative's state as a small coloured label. */
export function InitiativeStateBadge({ state }: { state: TInitiativeState }) {
  const { t } = useTranslation();
  return (
    <span
      className={cn("inline-flex rounded-sm px-1.5 py-0.5 text-caption-sm-medium", TONE[state] ?? TONE.DRAFT)}
      data-state={state}
    >
      {t(`initiatives.state.${state}`)}
    </span>
  );
}
