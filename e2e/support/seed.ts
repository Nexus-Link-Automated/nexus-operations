/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { readFileSync } from "node:fs";
import path from "node:path";

/** The roles e2e/seed/seed.py creates, one user each. */
export const ROLES = ["admin", "member", "guest"] as const;
export type Role = (typeof ROLES)[number];

export interface SeedUser {
  id: string;
  email: string;
  password: string;
  display_name: string;
  first_name: string;
  /** A personal access token (X-API-Key) for /api/v1. */
  token: string;
}

export interface SeedData {
  /** An enabled agent in the instance registry (no agent bridge runs it in this stack). */
  agent: { id: string; slug: string; name: string };
  workspace: { id: string; slug: string; name: string };
  project: { id: string; name: string; identifier: string };
  users: Record<Role, SeedUser>;
}

export const E2E_DIR = path.resolve(import.meta.dirname, "..");
export const AUTH_DIR = path.join(E2E_DIR, ".auth");

/** Where a role's signed-in browser state is saved by tests/auth.setup.ts. */
export function storageStatePath(role: Role): string {
  return path.join(AUTH_DIR, `${role}.json`);
}

let cached: SeedData | undefined;

/** The seed result written by bin/stack-up.sh. */
export function loadSeed(): SeedData {
  if (!cached) {
    const file = path.join(AUTH_DIR, "seed.json");
    try {
      cached = JSON.parse(readFileSync(file, "utf8")) as SeedData;
    } catch (error) {
      throw new Error(`No seed data at ${file}. Start and seed the stack first: bash e2e/bin/stack-up.sh`, {
        cause: error,
      });
    }
  }
  return cached;
}
