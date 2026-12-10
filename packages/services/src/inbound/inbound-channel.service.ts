/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { API_BASE_URL } from "@plane/constants";
import type {
  TInboundChannel,
  TInboundChannelInput,
  TInboundChannelWithToken,
  TInboundMessagePage,
  TIntakeSuggestion,
  TIntakeSuggestions,
} from "@plane/types";
import { APIService } from "../api.service";

/** A refusal from the inbound endpoints, with the API's status, `code` and field errors. */
export class InboundServiceError extends Error {
  readonly status: number;
  readonly code: string | null;
  readonly data: unknown;
  /** The API's own message, or "" when the answer had none (a network error, a proxy's HTML page, a crash). */
  readonly reason: string;

  constructor(status: number, data: unknown) {
    const body = (data && typeof data === "object" ? data : {}) as {
      error?: unknown;
      detail?: unknown;
      code?: unknown;
    };
    const message = typeof body.error === "string" ? body.error : typeof body.detail === "string" ? body.detail : "";
    super(message || `Intake request failed (${status || "network error"})`);
    this.name = "InboundServiceError";
    this.status = status;
    this.reason = message;
    this.code = typeof body.code === "string" ? body.code : null;
    this.data = data;
  }

  /** Field errors from a 400 `{"errors": {field: ...}}`. */
  get fieldErrors(): Record<string, unknown> {
    const errors = (this.data as { errors?: unknown } | undefined)?.errors;
    return errors && typeof errors === "object" ? (errors as Record<string, unknown>) : {};
  }
}

export function toInboundError(error: unknown): InboundServiceError {
  const response = (error as { response?: { status?: number; data?: unknown } } | undefined)?.response;
  return new InboundServiceError(response?.status ?? 0, response?.data);
}

/**
 * A project's intake channels and the AI triage suggestions on its intake items, through the web app's session
 * routes (the same paths as `/api/v1/`). Channels: project admins. Suggestions: members and admins.
 * Every failure is thrown as an `InboundServiceError`.
 */
export class InboundChannelService extends APIService {
  constructor(BASE_URL?: string) {
    super(BASE_URL || API_BASE_URL);
  }

  private channelsPath(workspaceSlug: string, projectId: string) {
    return `/api/workspaces/${workspaceSlug}/projects/${projectId}/inbound-channels/`;
  }

  private channelPath(workspaceSlug: string, projectId: string, channelId: string) {
    return `${this.channelsPath(workspaceSlug, projectId)}${channelId}/`;
  }

  private suggestionsPath(workspaceSlug: string, projectId: string, workItemId: string) {
    return `/api/workspaces/${workspaceSlug}/projects/${projectId}/intake-issues/${workItemId}/suggestions/`;
  }

  private call<T>(promise: Promise<{ data?: unknown } | undefined>): Promise<T> {
    return promise
      .then((response) => response?.data as T)
      .catch((error) => {
        throw toInboundError(error);
      });
  }

  async list(workspaceSlug: string, projectId: string): Promise<TInboundChannel[]> {
    return this.call<TInboundChannel[]>(this.get(this.channelsPath(workspaceSlug, projectId))).then(
      (channels) => channels ?? []
    );
  }

  async retrieve(workspaceSlug: string, projectId: string, channelId: string): Promise<TInboundChannel> {
    return this.call(this.get(this.channelPath(workspaceSlug, projectId, channelId)));
  }

  /** A webhook channel's answer carries its token, which is never shown again. */
  async create(
    workspaceSlug: string,
    projectId: string,
    data: TInboundChannelInput
  ): Promise<TInboundChannelWithToken> {
    return this.call(this.post(this.channelsPath(workspaceSlug, projectId), data));
  }

  /** Only the fields sent change; a secret left out is kept. */
  async update(
    workspaceSlug: string,
    projectId: string,
    channelId: string,
    data: TInboundChannelInput
  ): Promise<TInboundChannel> {
    return this.call(this.patch(this.channelPath(workspaceSlug, projectId, channelId), data));
  }

  async remove(workspaceSlug: string, projectId: string, channelId: string): Promise<void> {
    return this.call<void>(this.delete(this.channelPath(workspaceSlug, projectId, channelId))).then(() => undefined);
  }

  /** A new webhook token (in this answer only) or a new public form address. */
  async rotate(workspaceSlug: string, projectId: string, channelId: string): Promise<TInboundChannelWithToken> {
    return this.call(this.post(`${this.channelPath(workspaceSlug, projectId, channelId)}rotate/`, {}));
  }

  /** Logs in to the mailbox and opens the folder; nothing is read. */
  async testConnection(
    workspaceSlug: string,
    projectId: string,
    channelId: string
  ): Promise<{ ok: boolean; unseen?: number; error?: string }> {
    return this.call(this.post(`${this.channelPath(workspaceSlug, projectId, channelId)}test/`, {}));
  }

  async pollNow(workspaceSlug: string, projectId: string, channelId: string): Promise<void> {
    return this.call<void>(this.post(`${this.channelPath(workspaceSlug, projectId, channelId)}poll/`, {})).then(
      () => undefined
    );
  }

  async messages(
    workspaceSlug: string,
    projectId: string,
    channelId: string,
    before?: string
  ): Promise<TInboundMessagePage> {
    return this.call(
      this.get(
        `${this.channelPath(workspaceSlug, projectId, channelId)}messages/`,
        before ? { params: { before } } : {}
      )
    );
  }

  async suggestions(workspaceSlug: string, projectId: string, workItemId: string): Promise<TIntakeSuggestions> {
    return this.call(this.get(this.suggestionsPath(workspaceSlug, projectId, workItemId)));
  }

  /** Asks the AI again; the answer comes later (refresh the suggestions). */
  async refreshSuggestions(workspaceSlug: string, projectId: string, workItemId: string): Promise<void> {
    return this.call<void>(this.post(this.suggestionsPath(workspaceSlug, projectId, workItemId), {})).then(
      () => undefined
    );
  }

  async decide(
    workspaceSlug: string,
    projectId: string,
    workItemId: string,
    suggestionId: string,
    decision: "apply" | "dismiss"
  ): Promise<TIntakeSuggestion> {
    return this.call(
      this.post(`${this.suggestionsPath(workspaceSlug, projectId, workItemId)}${suggestionId}/${decision}/`, {})
    );
  }
}
