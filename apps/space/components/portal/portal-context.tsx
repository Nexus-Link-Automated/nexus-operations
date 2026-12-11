/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
// plane imports
import { PortalService, consumeSignInToken, isSignedOut } from "@plane/services";
import type { TPortalBranding, TPortalMe } from "@plane/types";

export type TPortalSession = "loading" | "signed_in" | "signed_out" | "missing" | "failed";

type TPortalContext = {
  portalKey: string;
  service: PortalService;
  branding: TPortalBranding | null;
  session: TPortalSession;
  me: TPortalMe | null;
  /** Ask the API who is signed in (after a sign-in link, or to retry). */
  refresh: () => Promise<void>;
  /** The session ended (sign-out, or a 401 from any call). */
  signedOut: () => void;
  /** The sign-in link's token, once: it was wiped from the address bar as soon as the portal mounted. */
  takeLinkToken: () => string | null;
};

const PortalContext = createContext<TPortalContext | undefined>(undefined);

/**
 * One portal's state for its pages: the service (which keeps the session's CSRF token in memory), the branding, and
 * who is signed in. Nothing about the session is readable by scripts: the cookie is HttpOnly.
 */
export function PortalProvider(props: { portalKey: string; children: ReactNode }) {
  const { portalKey, children } = props;
  const service = useMemo(() => new PortalService(portalKey), [portalKey]);
  const [branding, setBranding] = useState<TPortalBranding | null>(null);
  const [session, setSession] = useState<TPortalSession>("loading");
  const [me, setMe] = useState<TPortalMe | null>(null);
  const linkToken = useRef<string | null>(null);

  // A sign-in link lands on .../verify#token=...: take the token and clear it from the address bar before anything
  // else loads, so it doesn't linger in the history even when the portal can't be loaded.
  useEffect(() => {
    // (Kept if this runs twice, as in development: the second run finds the fragment already gone.)
    const token = consumeSignInToken(window);
    if (token) linkToken.current = token;
  }, []);

  const takeLinkToken = useCallback(() => {
    const token = linkToken.current;
    linkToken.current = null;
    return token;
  }, []);

  const refresh = useCallback(async () => {
    try {
      setBranding(await service.branding());
    } catch (error) {
      setSession((error as { status?: number }).status === 404 ? "missing" : "failed");
      return;
    }
    try {
      setMe(await service.me());
      setSession("signed_in");
    } catch (error) {
      setMe(null);
      setSession(isSignedOut(error) ? "signed_out" : "failed");
    }
  }, [service]);

  const signedOut = useCallback(() => {
    setMe(null);
    setSession("signed_out");
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const value = useMemo(
    () => ({ portalKey, service, branding, session, me, refresh, signedOut, takeLinkToken }),
    [portalKey, service, branding, session, me, refresh, signedOut, takeLinkToken]
  );
  return <PortalContext.Provider value={value}>{children}</PortalContext.Provider>;
}

export const usePortalContext = (): TPortalContext => {
  const context = useContext(PortalContext);
  if (!context) throw new Error("usePortalContext must be used within PortalProvider");
  return context;
};
