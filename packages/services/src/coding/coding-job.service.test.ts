/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { describe, expect, it, vi } from "vitest";
import { CodingJobService, CodingJobServiceError } from "./coding-job.service";

type TSpied = { get: () => Promise<unknown>; post: () => Promise<unknown>; patch: () => Promise<unknown> };

function service() {
  const coding = new CodingJobService("http://api");
  const get = vi.spyOn(coding as unknown as TSpied, "get");
  const post = vi.spyOn(coding as unknown as TSpied, "post");
  const patch = vi.spyOn(coding as unknown as TSpied, "patch");
  return { coding, get, post, patch };
}

describe("CodingJobService", () => {
  it("uses the session routes for jobs and settings", async () => {
    const { coding, get, post, patch } = service();
    get.mockResolvedValue({ data: { results: [{ id: "j1" }] } });
    post.mockResolvedValue({ data: { id: "j2" } });
    patch.mockResolvedValue({ data: { configured: true } });

    expect(await coding.list("acme", "p1", "w1")).toEqual([{ id: "j1" }]);
    expect(get).toHaveBeenCalledWith("/api/workspaces/acme/projects/p1/work-items/w1/coding-jobs/");

    await coding.start("acme", "p1", "w1", { action: "fix_bug", agent: "codex" });
    expect(post).toHaveBeenCalledWith("/api/workspaces/acme/projects/p1/work-items/w1/coding-jobs/", {
      action: "fix_bug",
      agent: "codex",
    });
    await coding.cancel("acme", "p1", "w1", "j1");
    expect(post).toHaveBeenCalledWith("/api/workspaces/acme/projects/p1/work-items/w1/coding-jobs/j1/cancel/", {});
    await coding.retry("acme", "p1", "w1", "j1");
    expect(post).toHaveBeenCalledWith("/api/workspaces/acme/projects/p1/work-items/w1/coding-jobs/j1/retry/", {});
    await coding.start("acme", "p1", "w1", { action: "fix_bug", agent: "claude", machine: "m1" });
    expect(post).toHaveBeenLastCalledWith("/api/workspaces/acme/projects/p1/work-items/w1/coding-jobs/", {
      action: "fix_bug",
      agent: "claude",
      machine: "m1",
    });
    await coding.retry("acme", "p1", "w1", "j1", { machine: null });
    expect(post).toHaveBeenLastCalledWith("/api/workspaces/acme/projects/p1/work-items/w1/coding-jobs/j1/retry/", {
      machine: null,
    });

    await coding.updateSettings("acme", "p1", { enabled: true });
    expect(patch).toHaveBeenCalledWith("/api/workspaces/acme/projects/p1/coding-settings/", { enabled: true });
  });

  it("answers a job's open question and reads the repository's pull request status", async () => {
    const { coding, get, post } = service();
    post.mockResolvedValue({ data: { id: "j1", status: "running" } });
    get.mockResolvedValue({ data: { provider: "github", pull_requests: true } });

    expect(await coding.answer("acme", "p1", "w1", "j1", "Use the v2 API.")).toEqual({ id: "j1", status: "running" });
    expect(post).toHaveBeenLastCalledWith("/api/workspaces/acme/projects/p1/work-items/w1/coding-jobs/j1/answer/", {
      text: "Use the v2 API.",
    });

    expect(await coding.getRepository("acme", "p1")).toEqual({ provider: "github", pull_requests: true });
    expect(get).toHaveBeenLastCalledWith("/api/workspaces/acme/projects/p1/coding-settings/repository/");
  });

  it("throws a refused answer with its code", async () => {
    const { coding, post } = service();
    post.mockRejectedValue({
      response: { status: 409, data: { error: "No open question.", code: "NO_OPEN_QUESTION" } },
    });

    const error = await coding.answer("acme", "p1", "w1", "j1", "Yes").catch((e) => e);

    expect(error).toBeInstanceOf(CodingJobServiceError);
    expect(error.code).toBe("NO_OPEN_QUESTION");
  });

  it("reads a job's events, after a seq when given", async () => {
    const { coding, get } = service();
    const event = { seq: 3, kind: "tool", text: "pytest -q", created_at: "2026-11-17T10:00:00Z" };
    get.mockResolvedValue({ data: { results: [event], has_more: true } });

    expect(await coding.listEvents("acme", "p1", "w1", "j1")).toEqual({ results: [event], has_more: true });
    expect(get).toHaveBeenLastCalledWith("/api/workspaces/acme/projects/p1/work-items/w1/coding-jobs/j1/events/", {});

    get.mockResolvedValue({ data: { results: [], has_more: false } });
    expect(await coding.listEvents("acme", "p1", "w1", "j1", 3)).toEqual({ results: [], has_more: false });
    expect(get).toHaveBeenLastCalledWith("/api/workspaces/acme/projects/p1/work-items/w1/coding-jobs/j1/events/", {
      params: { after: 3 },
    });
  });

  it("throws a failed events read as a CodingJobServiceError", async () => {
    const { coding, get } = service();
    get.mockRejectedValue({ response: { status: 404, data: { error: "Not found." } } });

    const error = await coding.listEvents("acme", "p1", "w1", "j1").catch((e) => e);

    expect(error).toBeInstanceOf(CodingJobServiceError);
    expect(error.status).toBe(404);
  });

  it("throws the API's refusal with its status, code and message", async () => {
    const { coding, post } = service();
    post.mockRejectedValue({
      response: { status: 409, data: { error: "Already running.", code: "JOB_ACTIVE", job_id: "j1" } },
    });

    const error = await coding.start("acme", "p1", "w1", { action: "fix_bug", agent: "codex" }).catch((e) => e);

    expect(error).toBeInstanceOf(CodingJobServiceError);
    expect(error.status).toBe(409);
    expect(error.code).toBe("JOB_ACTIVE");
    expect(error.message).toBe("Already running.");
  });

  it("keeps field errors from a 400", async () => {
    const { coding, patch } = service();
    patch.mockRejectedValue({
      response: { status: 400, data: { error: "The request is not valid.", errors: { repo_url: ["Bad."] } } },
    });

    const error = await coding.updateSettings("acme", "p1", { repo_url: "x" }).catch((e) => e);

    expect(error.code).toBeNull();
    expect(error.fieldErrors).toEqual({ repo_url: ["Bad."] });
  });

  it("reads the GitHub link-back status and sends its settings", async () => {
    const { coding, get, patch } = service();
    get.mockResolvedValue({ data: { webhook_configured: true, last_delivery: null } });
    patch.mockResolvedValue({ data: { retry_on_ci_failure: true } });

    expect(await coding.getGitHubStatus("acme", "p1")).toEqual({ webhook_configured: true, last_delivery: null });
    expect(get).toHaveBeenLastCalledWith("/api/workspaces/acme/projects/p1/coding-settings/github/");
    await coding.updateSettings("acme", "p1", { retry_on_ci_failure: true, ci_retry_limit: 2, done_state: null });
    expect(patch).toHaveBeenLastCalledWith("/api/workspaces/acme/projects/p1/coding-settings/", {
      retry_on_ci_failure: true,
      ci_retry_limit: 2,
      done_state: null,
    });
  });

  it("turns a refused GitHub status into a coding error with its code", async () => {
    const { coding, get } = service();
    get.mockRejectedValue({ error: "Only project admins can see the GitHub webhook's status." });
    await expect(coding.getGitHubStatus("acme", "p1")).rejects.toBeInstanceOf(CodingJobServiceError);
  });
});
