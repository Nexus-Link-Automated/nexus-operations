/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { action, makeObservable, observable, runInAction } from "mobx";
import { InboundChannelService } from "@plane/services";
import type {
  TInboundChannel,
  TInboundChannelInput,
  TInboundChannelWithToken,
  TInboundMessagePage,
  TIntakeSuggestion,
  TIntakeSuggestions,
} from "@plane/types";

/** The REST calls the store makes. `InboundChannelService` in the app; a fake in tests. */
export type TInboundChannelStoreService = Pick<
  InboundChannelService,
  | "list"
  | "create"
  | "update"
  | "remove"
  | "rotate"
  | "testConnection"
  | "pollNow"
  | "messages"
  | "suggestions"
  | "refreshSuggestions"
  | "decide"
>;

/** The channel as stored: a webhook token is shown once by whoever made it, never kept. */
const withoutToken = (channel: TInboundChannelWithToken): TInboundChannel => {
  const copy: Partial<TInboundChannelWithToken> = { ...channel };
  delete copy.token;
  return copy as TInboundChannel;
};

const upsert = <T extends { id: string }>(items: T[], item: T) =>
  items.some((existing) => existing.id === item.id)
    ? items.map((existing) => (existing.id === item.id ? item : existing))
    : [...items, item];

export interface IInboundChannelStore {
  /** Project id → its channels, oldest first, once loaded. */
  channelsMap: Record<string, TInboundChannel[]>;
  /** Work item id → its triage suggestions, once loaded. */
  suggestionsMap: Record<string, TIntakeSuggestions>;
  getChannels: (projectId: string | null | undefined) => TInboundChannel[] | undefined;
  getSuggestions: (workItemId: string | null | undefined) => TIntakeSuggestions | undefined;
  fetchChannels: (workspaceSlug: string, projectId: string) => Promise<TInboundChannel[]>;
  /** A webhook channel's answer carries its token, which the store does not keep. */
  createChannel: (
    workspaceSlug: string,
    projectId: string,
    data: TInboundChannelInput
  ) => Promise<TInboundChannelWithToken>;
  updateChannel: (
    workspaceSlug: string,
    projectId: string,
    channelId: string,
    data: TInboundChannelInput
  ) => Promise<TInboundChannel>;
  removeChannel: (workspaceSlug: string, projectId: string, channelId: string) => Promise<void>;
  rotateChannel: (workspaceSlug: string, projectId: string, channelId: string) => Promise<TInboundChannelWithToken>;
  testConnection: (
    workspaceSlug: string,
    projectId: string,
    channelId: string
  ) => Promise<{ ok: boolean; unseen?: number; error?: string }>;
  pollNow: (workspaceSlug: string, projectId: string, channelId: string) => Promise<void>;
  fetchMessages: (
    workspaceSlug: string,
    projectId: string,
    channelId: string,
    before?: string
  ) => Promise<TInboundMessagePage>;
  fetchSuggestions: (workspaceSlug: string, projectId: string, workItemId: string) => Promise<TIntakeSuggestions>;
  refreshSuggestions: (workspaceSlug: string, projectId: string, workItemId: string) => Promise<void>;
  decideSuggestion: (
    workspaceSlug: string,
    projectId: string,
    workItemId: string,
    suggestionId: string,
    decision: "apply" | "dismiss"
  ) => Promise<TIntakeSuggestion>;
}

/**
 * Intake channels per project and triage suggestions per intake item. Every action throws the API's refusal as an
 * `InboundServiceError` for the caller to show.
 */
export class InboundChannelStore implements IInboundChannelStore {
  channelsMap: Record<string, TInboundChannel[]> = {};
  suggestionsMap: Record<string, TIntakeSuggestions> = {};

  private service: TInboundChannelStoreService;
  // The newest list request per project: an older one that answers later is dropped.
  private requests: Record<string, number> = {};

  constructor(options: { service?: TInboundChannelStoreService } = {}) {
    makeObservable<InboundChannelStore, "putChannel">(this, {
      channelsMap: observable,
      suggestionsMap: observable,
      fetchChannels: action,
      createChannel: action,
      updateChannel: action,
      removeChannel: action,
      rotateChannel: action,
      fetchSuggestions: action,
      decideSuggestion: action,
      putChannel: action,
    });
    this.service = options.service ?? new InboundChannelService();
  }

  getChannels = (projectId: string | null | undefined) => (projectId ? this.channelsMap[projectId] : undefined);

  getSuggestions = (workItemId: string | null | undefined) =>
    workItemId ? this.suggestionsMap[workItemId] : undefined;

  fetchChannels = async (workspaceSlug: string, projectId: string) => {
    const requestId = (this.requests[projectId] ?? 0) + 1;
    this.requests[projectId] = requestId;
    const channels = await this.service.list(workspaceSlug, projectId);
    if (this.requests[projectId] !== requestId) return this.channelsMap[projectId] ?? channels;
    runInAction(() => {
      this.channelsMap[projectId] = channels;
    });
    return channels;
  };

  createChannel = async (workspaceSlug: string, projectId: string, data: TInboundChannelInput) => {
    const created = await this.service.create(workspaceSlug, projectId, data);
    this.putChannel(projectId, withoutToken(created));
    return created;
  };

  updateChannel = async (workspaceSlug: string, projectId: string, channelId: string, data: TInboundChannelInput) => {
    const channel = await this.service.update(workspaceSlug, projectId, channelId, data);
    this.putChannel(projectId, channel);
    return channel;
  };

  removeChannel = async (workspaceSlug: string, projectId: string, channelId: string) => {
    await this.service.remove(workspaceSlug, projectId, channelId);
    runInAction(() => {
      const channels = this.channelsMap[projectId];
      if (channels) this.channelsMap[projectId] = channels.filter((channel) => channel.id !== channelId);
    });
  };

  rotateChannel = async (workspaceSlug: string, projectId: string, channelId: string) => {
    const rotated = await this.service.rotate(workspaceSlug, projectId, channelId);
    this.putChannel(projectId, withoutToken(rotated));
    return rotated;
  };

  testConnection = (workspaceSlug: string, projectId: string, channelId: string) =>
    this.service.testConnection(workspaceSlug, projectId, channelId);

  pollNow = (workspaceSlug: string, projectId: string, channelId: string) =>
    this.service.pollNow(workspaceSlug, projectId, channelId);

  fetchMessages = (workspaceSlug: string, projectId: string, channelId: string, before?: string) =>
    this.service.messages(workspaceSlug, projectId, channelId, before);

  fetchSuggestions = async (workspaceSlug: string, projectId: string, workItemId: string) => {
    const suggestions = await this.service.suggestions(workspaceSlug, projectId, workItemId);
    runInAction(() => {
      this.suggestionsMap[workItemId] = suggestions;
    });
    return suggestions;
  };

  refreshSuggestions = (workspaceSlug: string, projectId: string, workItemId: string) =>
    this.service.refreshSuggestions(workspaceSlug, projectId, workItemId);

  decideSuggestion = async (
    workspaceSlug: string,
    projectId: string,
    workItemId: string,
    suggestionId: string,
    decision: "apply" | "dismiss"
  ) => {
    const decided = await this.service.decide(workspaceSlug, projectId, workItemId, suggestionId, decision);
    runInAction(() => {
      const current = this.suggestionsMap[workItemId];
      if (current) this.suggestionsMap[workItemId] = { ...current, results: upsert(current.results, decided) };
    });
    return decided;
  };

  private putChannel(projectId: string, channel: TInboundChannel) {
    const channels = this.channelsMap[projectId];
    if (channels) this.channelsMap[projectId] = upsert(channels, channel);
  }
}
