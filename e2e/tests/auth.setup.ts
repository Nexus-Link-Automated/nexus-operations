/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { mkdirSync } from "node:fs";
import { expect, request, test as setup } from "@playwright/test";
import { AUTH_DIR, loadSeed, ROLES, storageStatePath } from "../support/seed";

// Signs each seeded user in once, through the same form post the sign-in page makes, and saves
// the session cookie for the specs (storageState). Only tests/sign-in.spec.ts uses the UI to sign in.
for (const role of ROLES) {
  setup(`sign in as ${role}`, async ({ baseURL }) => {
    const user = loadSeed().users[role];
    mkdirSync(AUTH_DIR, { recursive: true });
    const context = await request.newContext({ baseURL: baseURL! });
    try {
      const csrf = await context.get("/auth/get-csrf-token/");
      expect(csrf.ok(), await csrf.text()).toBeTruthy();
      const { csrf_token: csrfToken } = (await csrf.json()) as { csrf_token: string };

      const signIn = await context.post("/auth/sign-in/", {
        form: { csrfmiddlewaretoken: csrfToken, email: user.email, password: user.password },
        headers: { Origin: baseURL!, Referer: `${baseURL!}/` },
        maxRedirects: 0,
      });
      const location = signIn.headers()["location"] ?? "";
      expect(signIn.status(), `sign-in answered ${signIn.status()}`).toBe(302);
      expect(location, "sign-in redirected with an error").not.toContain("error_code");

      const me = await context.get("/api/users/me/");
      expect(me.ok(), `GET /api/users/me/ after signing in: ${me.status()}`).toBeTruthy();
      expect(((await me.json()) as { email: string }).email).toBe(user.email);

      await context.storageState({ path: storageStatePath(role) });
    } finally {
      await context.dispose();
    }
  });
}
