/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

// plane imports
import {
  AiStarFourOutline,
  AnalyticsOutline,
  ChatOutline,
  ImageOutline,
  LockOutline,
  MailOutline,
  SearchOutline,
  SettingsOutline,
  WorkspaceOutline,
} from "@makeplane/propel/icons";
// types
import type { TSidebarMenuItem } from "./types";

export type TCoreSidebarMenuKey =
  | "general"
  | "email"
  | "workspace"
  | "authentication"
  | "ai"
  | "agents"
  | "messages"
  | "usage-prices"
  | "search"
  | "image";

export const coreSidebarMenuLinks: Record<TCoreSidebarMenuKey, TSidebarMenuItem> = {
  general: {
    Icon: SettingsOutline,
    name: "General",
    description: "Identify your instances and get key details.",
    href: `/general/`,
  },
  email: {
    Icon: MailOutline,
    name: "Email",
    description: "Configure your SMTP controls.",
    href: `/email/`,
  },
  workspace: {
    Icon: WorkspaceOutline,
    name: "Workspaces",
    description: "Manage all workspaces on this instance.",
    href: `/workspace/`,
  },
  authentication: {
    Icon: LockOutline,
    name: "Authentication",
    description: "Configure authentication modes.",
    href: `/authentication/`,
  },
  ai: {
    Icon: AiStarFourOutline,
    name: "Artificial intelligence",
    description: "Configure your OpenAI creds.",
    href: `/ai/`,
  },
  agents: {
    Icon: ChatOutline,
    name: "Agents",
    description: "Configure the agents members can chat with.",
    href: `/agents/`,
  },
  messages: {
    // The web app's icon for Messages.
    Icon: ChatOutline,
    name: "Messages",
    description: "Message retention, exports and rate limits.",
    href: `/messages/`,
  },
  "usage-prices": {
    Icon: AnalyticsOutline,
    name: "Usage prices",
    description: "Prices per model for the cost of coding jobs and agents.",
    href: `/usage-prices/`,
  },
  search: {
    Icon: SearchOutline,
    name: "Search",
    description: "Search index, backfill and optional embeddings.",
    href: `/search/`,
  },
  image: {
    Icon: ImageOutline,
    name: "Images in Plane",
    description: "Allow third-party image libraries.",
    href: `/image/`,
  },
};
