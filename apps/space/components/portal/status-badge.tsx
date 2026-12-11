/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { TPortalStatus } from "@plane/types";

export const fieldClass =
  "w-full rounded-md border border-subtle bg-surface-1 px-3 py-2 text-body-sm-regular text-primary outline-none focus:border-accent-strong aria-[invalid=true]:border-danger-strong";

const TONE: Record<TPortalStatus, string> = {
  received: "bg-layer-2 text-secondary",
  in_progress: "bg-accent-subtle text-accent-primary",
  done: "bg-success-subtle text-success-primary",
  closed: "bg-layer-2 text-tertiary",
};

/** A request's portal status: Received, In progress, Done or Closed. */
export function StatusBadge(props: { status: TPortalStatus; label: string }) {
  return (
    <span className={`shrink-0 rounded-sm px-2 py-0.5 text-caption-md-medium ${TONE[props.status] ?? TONE.received}`}>
      {props.label}
    </span>
  );
}
