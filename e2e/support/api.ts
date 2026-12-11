/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { expect, request, type APIRequestContext, type APIResponse } from "@playwright/test";
import { loadSeed, type Role } from "./seed";

export interface WorkItem {
  id: string;
  name: string;
  sequence_id: number;
  project: string;
  state: string;
}

/**
 * The public API (/api/v1) as one seeded user, authenticated with their personal access token.
 * Specs use it to create the data a test needs, so the browser part only covers what is under test.
 * Add a method here when a new slice needs to seed something; keep each one a thin wrapper over a
 * documented /api/v1 route.
 */
export class PlaneApi {
  private constructor(
    readonly context: APIRequestContext,
    readonly role: Role
  ) {}

  static async as(role: Role, baseURL: string): Promise<PlaneApi> {
    const user = loadSeed().users[role];
    const context = await request.newContext({
      baseURL,
      extraHTTPHeaders: { "X-API-Key": user.token, Accept: "application/json" },
    });
    return new PlaneApi(context, role);
  }

  async dispose(): Promise<void> {
    await this.context.dispose();
  }

  /** `path` is relative to /api/v1/workspaces/<seeded workspace>/. */
  workspacePath(path: string): string {
    return `/api/v1/workspaces/${loadSeed().workspace.slug}/${path.replace(/^\/+/, "")}`;
  }

  /** `path` is relative to /api/v1/workspaces/<seeded workspace>/projects/<seeded project>/. */
  projectPath(path: string): string {
    return this.workspacePath(`projects/${loadSeed().project.id}/${path.replace(/^\/+/, "")}`);
  }

  async get<T>(path: string): Promise<T> {
    return json<T>(await this.context.get(path), `GET ${path}`);
  }

  async post<T>(path: string, data: unknown): Promise<T> {
    return json<T>(await this.context.post(path, { data }), `POST ${path}`);
  }

  async patch<T>(path: string, data: unknown): Promise<T> {
    return json<T>(await this.context.patch(path, { data }), `PATCH ${path}`);
  }

  async delete(path: string): Promise<void> {
    const response = await this.context.delete(path);
    expect(response.status(), `DELETE ${path}: ${await response.text()}`).toBeLessThan(300);
  }

  /**
   * A new project with Plane's default states, the caller as its admin, and `memberIds` added as
   * members (role 15) or guests (role 5). Use it when a spec changes project settings, so it
   * cannot disturb specs running in parallel on the seeded project.
   */
  async createProject(name: string, members: { id: string; role: 5 | 15 | 20 }[] = []): Promise<Project> {
    const identifier = randomIdentifier();
    const project = await this.post<Project>(this.workspacePath("projects/"), { name, identifier });
    for (const member of members) {
      // One at a time: each adds a row to the same project's member list.
      // oxlint-disable-next-line no-await-in-loop
      await this.post(this.workspacePath(`projects/${project.id}/members/`), {
        member: member.id,
        role: member.role,
      });
    }
    return project;
  }

  /** Work item in the seeded project, or in `projectId`. */
  createWorkItem(name: string, extra: Record<string, unknown> = {}, projectId?: string): Promise<WorkItem> {
    const path = projectId ? this.workspacePath(`projects/${projectId}/work-items/`) : this.projectPath("work-items/");
    return this.post<WorkItem>(path, { name, ...extra });
  }

  deleteWorkItem(id: string): Promise<void> {
    return this.delete(this.projectPath(`work-items/${id}/`));
  }

  /** Turns coding jobs on for a project (needs a project admin who is also a workspace admin). */
  configureCodingJobs(projectId: string, repoUrl = "https://github.com/example/e2e-repo"): Promise<unknown> {
    return this.patch(this.workspacePath(`projects/${projectId}/coding-settings/`), {
      enabled: true,
      repo_url: repoUrl,
    });
  }

  /** A queued coding job. Nothing is dispatched until a machine asks for work. */
  startCodingJob(
    projectId: string,
    workItemId: string,
    body: { action: "fix_bug" | "write_test" | "write_and_run_test"; agent: "codex" | "claude" } = {
      action: "fix_bug",
      agent: "codex",
    }
  ): Promise<{ id: string; status: string }> {
    return this.post(this.workspacePath(`projects/${projectId}/work-items/${workItemId}/coding-jobs/`), body);
  }
}

export interface Project {
  id: string;
  name: string;
  identifier: string;
}

function randomIdentifier(): string {
  const letters = "ABCDEFGHJKLMNPQRSTUVWXYZ";
  let identifier = "E";
  for (let i = 0; i < 5; i++) identifier += letters[Math.floor(Math.random() * letters.length)];
  return identifier;
}

async function json<T>(response: APIResponse, what: string): Promise<T> {
  const body = await response.text();
  expect(response.ok(), `${what} answered ${response.status()}: ${body}`).toBeTruthy();
  return (body ? JSON.parse(body) : undefined) as T;
}

/** A name no other test or earlier run uses, so specs never depend on each other's data. */
export function uniqueName(prefix: string): string {
  return `${prefix} ${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}
