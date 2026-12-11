/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { test as base, type Page } from "@playwright/test";
import { PlaneApi } from "./api";
import { loadSeed, storageStatePath, type Role, type SeedData } from "./seed";

interface Fixtures {
  /** Users, workspace and project from e2e/seed/seed.py. */
  seed: SeedData;
  /** The public API as the workspace admin (personal access token). */
  api: PlaneApi;
  /** The public API as another seeded role. Disposed after the test. */
  apiAs: (role: Role) => Promise<PlaneApi>;
  /** A page in a fresh browser context signed in as `role`, alongside the test's own `page`. */
  pageAs: (role: Role) => Promise<Page>;
}

/**
 * Every spec imports `test` and `expect` from here. The default `page` is signed in as the
 * workspace admin; switch a whole file with `test.use({ storageState: storageStatePath("guest") })`.
 */
// Playwright reads fixture dependencies from the first parameter, so it must be a destructuring
// pattern even when a fixture depends on nothing.
/* oxlint-disable no-empty-pattern */
export const test = base.extend<Fixtures>({
  storageState: async ({}, use) => {
    await use(storageStatePath("admin"));
  },
  seed: async ({}, use) => {
    await use(loadSeed());
  },
  /* oxlint-enable no-empty-pattern */
  api: async ({ baseURL }, use) => {
    const api = await PlaneApi.as("admin", baseURL!);
    await use(api);
    await api.dispose();
  },
  apiAs: async ({ baseURL }, use) => {
    const opened: PlaneApi[] = [];
    await use(async (role) => {
      const api = await PlaneApi.as(role, baseURL!);
      opened.push(api);
      return api;
    });
    await Promise.all(opened.map((api) => api.dispose()));
  },
  pageAs: async ({ browser }, use) => {
    const contexts: Awaited<ReturnType<typeof browser.newContext>>[] = [];
    await use(async (role) => {
      const context = await browser.newContext({ storageState: storageStatePath(role) });
      contexts.push(context);
      return context.newPage();
    });
    await Promise.all(contexts.map((context) => context.close()));
  },
});

export { expect } from "@playwright/test";
