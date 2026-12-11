/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

export const NAMESPACES = [
  "accessibility",
  "agents",
  "auth",
  "automation",
  "coding",
  "common",
  "customers",
  "cycle",
  "editor",
  "empty-state",
  "home",
  "inbound",
  "inbox",
  "integration",
  "messages",
  "module",
  "navigation",
  "notification",
  "page",
  "page-collections",
  "planning",
  "portal",
  "power-k",
  "project",
  "project-settings",
  "search",
  "settings",
  "sla",
  "stickies",
  "template",
  "time-logs",
  "tour",
  "update",
  "usage",
  "wiki",
  "work-item",
  "work-item-type",
  "work-item-schema",
  "workflow",
  "workspace",
  "workspace-dashboard",
  "workspace-settings",
] as const;

export type TNamespace = (typeof NAMESPACES)[number];

export const DEFAULT_NAMESPACE: TNamespace = "common";
