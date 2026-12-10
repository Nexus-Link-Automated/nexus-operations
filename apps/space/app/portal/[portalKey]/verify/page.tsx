/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
// plane imports
import { useTranslation } from "@plane/i18n";
// components
import { LogoSpinner } from "@/components/common/logo-spinner";
import { usePortalContext } from "@/components/portal/portal-context";

/**
 * Where a sign-in link lands. The token is in the fragment, so it never reaches a server log; it is traded for the
 * session with a POST, so a mail scanner that opens the link doesn't use it up. The portal clears the fragment from the
 * address bar as soon as it mounts (see PortalProvider).
 */
function PortalVerifyPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { portalKey, service, refresh, takeLinkToken } = usePortalContext();
  const [failed, setFailed] = useState(false);
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    // Read (and wiped from the address bar) by the portal as soon as it mounted.
    const token = takeLinkToken();
    if (!token) {
      setFailed(true);
      return;
    }
    service
      .verify(token)
      .then(async () => {
        await refresh();
        return navigate(`/portal/${portalKey}`, { replace: true });
      })
      .catch(() => setFailed(true));
  }, [service, refresh, navigate, portalKey, takeLinkToken]);

  if (failed)
    return (
      <div className="flex flex-col items-center gap-3 py-12 text-center">
        <p role="alert" className="text-body-sm-regular text-secondary">
          {t("portal.verify.failed")}
        </p>
        <Link to={`/portal/${portalKey}`} className="text-body-sm-medium text-accent-primary hover:underline">
          {t("portal.verify.new_link")}
        </Link>
      </div>
    );
  return (
    <div className="flex flex-col items-center gap-3 py-12" aria-busy="true">
      <LogoSpinner />
      <span role="status" className="text-body-sm-regular text-secondary">
        {t("portal.verify.signing_in")}
      </span>
    </div>
  );
}

export default PortalVerifyPage;
