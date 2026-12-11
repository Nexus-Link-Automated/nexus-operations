/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { Badge } from "@makeplane/propel/components/badge";
import { Tooltip } from "@makeplane/propel/components/tooltip";
import { useTranslation } from "@plane/i18n";
import { EInboxIssueSource } from "@plane/types";

type Props = {
  source: EInboxIssueSource | undefined;
  /** The address the email or form gave, when the API sends it. */
  email?: string | null;
  /** The intake list: the badge only, no address. */
  compact?: boolean;
};

/** Whether an intake item's sender came from outside, unchecked: an email (no SPF/DKIM check) or a public form. */
export const hasUnverifiedSender = (source: EInboxIssueSource | undefined) =>
  source === EInboxIssueSource.EMAIL || source === EInboxIssueSource.FORMS;

/**
 * The sender of an intake item that came by email or a public web form, marked as unverified: nothing checks the
 * address (no SPF or DKIM, and a form takes whatever is typed), so anyone could have forged it. The address is
 * rendered as text.
 */
export function UnverifiedSender({ source, email, compact = false }: Props) {
  const { t } = useTranslation();
  if (!hasUnverifiedSender(source)) return null;
  const warning = t("intake_sender.unverified_tooltip");
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5" data-testid="unverified-sender">
      {!compact && (
        <span className="min-w-0 truncate text-body-xs-regular text-secondary">
          {email
            ? t("intake_sender.from", { email })
            : t(source === EInboxIssueSource.FORMS ? "intake_sender.via_form" : "intake_sender.via_email")}
        </span>
      )}
      <Tooltip label={warning}>
        <span tabIndex={0} className="inline-flex shrink-0 rounded-sm outline-none focus-visible:ring-1">
          <Badge variant="warning" size="sm" label={t("intake_sender.unverified")} />
          <span className="sr-only">{warning}</span>
        </span>
      </Tooltip>
    </span>
  );
}
