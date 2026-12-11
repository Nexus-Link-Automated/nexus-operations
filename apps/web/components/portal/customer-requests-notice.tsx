/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useState } from "react";
// plane imports
import { useTranslation } from "@plane/i18n";
import { PortalAdminService } from "@plane/services";

type Props = {
  workspaceSlug: string;
  customerId: string;
  /** Injected in tests. */
  service?: Pick<PortalAdminService, "customerPortal">;
};

const defaultService = new PortalAdminService();

/**
 * Above a customer's Requests tab while its contacts can sign in to the portal: they read every request listed here
 * (title, description and status), so staff write them knowing that. Shows nothing otherwise, or if the portal
 * can't be read.
 */
export function CustomerRequestsPortalNotice(props: Props) {
  const { workspaceSlug, customerId, service = defaultService } = props;
  const { t } = useTranslation();
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    let live = true;
    setVisible(false);
    service
      .customerPortal(workspaceSlug, customerId)
      .then((portal) => {
        if (live) setVisible(portal.enabled && portal.workspace_enabled);
        return portal;
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [service, workspaceSlug, customerId]);

  if (!visible) return null;
  return (
    <p
      role="note"
      className="mb-3 rounded-md bg-warning-subtle px-3 py-2 text-body-xs-regular text-warning-primary"
      data-testid="customer-requests-portal-notice"
    >
      {t("portal.customer.requests_visible")}
    </p>
  );
}
