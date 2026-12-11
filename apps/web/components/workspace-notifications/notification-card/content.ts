/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { replaceUnderscoreIfSnakeCase } from "@plane/utils";
import type { TNotificationContentMap } from "@/components/workspace-notifications/sidebar/notification-card/content";

/** The summary an SLA alert carries, without the "SLA warning: " it starts with and its final full stop. */
export const slaNotificationValue = (newValue: string | undefined): string =>
  (newValue ?? "")
    .replace(/^SLA (warning|breached):\s*/i, "")
    .replace(/\.\s*$/, "")
    .trim();

// Additional notification content map for CE (EE extends this)
export const ADDITIONAL_NOTIFICATION_CONTENT_MAP: TNotificationContentMap = {
  // An SLA warning or breach on a customer request linked to the work item (plane.sla.escalation): verb is
  // "warning" or "breached", new_value the summary ("first response for … is due in 1h 05m …").
  sla: ({ verb, newValue }) => ({
    action: verb === "breached" ? "SLA breached:" : "SLA warning:",
    value: slaNotificationValue(newValue),
    showConnector: false,
  }),
};

// Fallback action renderer for fields not in the map
export const renderAdditionalAction = (notificationField: string, verb: string | undefined) => {
  const baseAction = !["comment", "archived_at"].includes(notificationField) ? verb : "";
  return `${baseAction} ${replaceUnderscoreIfSnakeCase(notificationField)}`;
};

// Fallback value renderer for fields not in the map
export const renderAdditionalValue = (
  _notificationField: string | undefined,
  newValue: string | undefined,
  _oldValue: string | undefined
) => newValue;

export const shouldShowConnector = (notificationField: string | undefined) =>
  !["comment", "archived_at", "None", "assignees", "labels", "start_date", "target_date", "parent"].includes(
    notificationField || ""
  );

export const shouldRender = (notificationField: string | undefined, verb: string | undefined) => verb !== "deleted";
