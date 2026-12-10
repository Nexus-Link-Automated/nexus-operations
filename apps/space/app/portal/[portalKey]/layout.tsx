/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useState } from "react";
import { Link, Outlet, useParams } from "react-router";
// plane imports
import { Button } from "@makeplane/propel/components/button";
import { useTranslation } from "@plane/i18n";
import { isSignedOut } from "@plane/services";
// components
import { LogoSpinner } from "@/components/common/logo-spinner";
import { PortalProvider, usePortalContext } from "@/components/portal/portal-context";

/**
 * The portal is the customer's page, not Plane's: no "Plane Publish" title or description. Its addresses (portal key,
 * request ids) are not sent to other sites in a Referer: storage downloads and the logo get none.
 */
export const meta = () => [
  { title: "Customer portal" },
  { name: "robots", content: "noindex, nofollow" },
  { name: "referrer", content: "same-origin" },
];

function PortalFrame() {
  const { t } = useTranslation();
  const { portalKey, branding, session, me, service, refresh, signedOut } = usePortalContext();
  const [signOutFailed, setSignOutFailed] = useState(false);

  useEffect(() => {
    if (branding?.name) document.title = branding.name;
  }, [branding?.name]);

  const signOut = () => {
    setSignOutFailed(false);
    service
      .logout()
      .then(signedOut)
      .catch((error) => {
        // Already signed out: fine. Anything else: the session may still be valid, so don't pretend it ended.
        if (isSignedOut(error)) signedOut();
        else setSignOutFailed(true);
      });
  };

  if (session === "loading")
    return (
      <main className="flex min-h-screen items-center justify-center bg-surface-2" aria-busy="true">
        <LogoSpinner />
        <span className="sr-only" role="status">
          {t("portal.loading")}
        </span>
      </main>
    );
  if (session === "missing" || session === "failed")
    return (
      <main className="flex min-h-screen flex-col items-center justify-center gap-3 bg-surface-2 p-6">
        <p role="alert" className="text-body-sm-regular text-secondary">
          {t(session === "missing" ? "portal.not_found" : "portal.load_failed")}
        </p>
        {session === "failed" && (
          <Button
            variant="secondary"
            size="md"
            stretch="auto"
            label={t("portal.retry")}
            onClick={() => void refresh()}
          />
        )}
      </main>
    );

  return (
    <div className="min-h-screen bg-surface-2">
      <header className="border-b border-subtle bg-surface-1">
        <div className="mx-auto flex max-w-3xl items-center justify-between gap-3 px-4 py-3">
          <Link to={`/portal/${portalKey}`} className="flex min-w-0 items-center gap-2">
            {branding?.logo_url && (
              <img
                src={branding.logo_url}
                alt=""
                referrerPolicy="no-referrer"
                className="h-8 w-auto max-w-32 object-contain"
              />
            )}
            <span className="truncate text-body-md-semibold text-primary">{branding?.name}</span>
          </Link>
          {session === "signed_in" && me && (
            <div className="flex items-center gap-3">
              <span className="hidden text-body-xs-regular text-secondary sm:inline">
                {t("portal.signed_in_as", { name: me.contact.name, customer: me.customer.name })}
              </span>
              <Button
                variant="secondary"
                size="sm"
                stretch="auto"
                label={t("portal.sign_out")}
                onClick={signOut}
              />
            </div>
          )}
        </div>
        {signOutFailed && (
          <p role="alert" className="mx-auto max-w-3xl px-4 pb-3 text-body-xs-regular text-danger-primary">
            {t("portal.sign_out_failed")}
          </p>
        )}
      </header>
      <main className="mx-auto max-w-3xl px-4 py-6">
        <Outlet />
      </main>
    </div>
  );
}

/** The customer portal: a customer's contacts sign in with an emailed link and follow their own requests. */
export default function PortalLayout() {
  const { portalKey = "" } = useParams();
  return (
    <PortalProvider key={portalKey} portalKey={portalKey}>
      <PortalFrame />
    </PortalProvider>
  );
}
