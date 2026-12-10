/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { action, makeObservable, observable, runInAction } from "mobx";
import { WorkspaceDashboardService } from "@plane/services";
import type {
  TWorkspaceDashboardLayout,
  TWorkspaceDashboardLayoutItem,
  TWorkspaceDashboardWidgetData,
  TWorkspaceDashboardWidgetDefinition,
  TWorkspaceDashboardWidgetKey,
  TWorkspaceDashboardWidgetParams,
  TWorkspaceDashboardWidgetSize,
} from "@plane/types";

/** The REST calls the store makes. `WorkspaceDashboardService` in the app; a fake in tests. */
export type TWorkspaceDashboardStoreService = Pick<
  WorkspaceDashboardService,
  "listWidgets" | "getWidgetData" | "getLayout" | "saveLayout" | "resetLayout"
>;

export type TWidgetDataState = {
  status: "loading" | "ready" | "error";
  data?: TWorkspaceDashboardWidgetData;
  error?: Error;
};

export interface IWorkspaceDashboardStore {
  /** Workspace slug → the widgets the user may add, once loaded. */
  widgetsMap: Record<string, TWorkspaceDashboardWidgetDefinition[]>;
  /** Workspace slug → the user's layout, once loaded. */
  layoutMap: Record<string, TWorkspaceDashboardLayout>;
  /** `<slug>/<layout item id>` → that widget's data. */
  dataMap: Record<string, TWidgetDataState>;
  getWidgetDefinition: (
    workspaceSlug: string,
    key: TWorkspaceDashboardWidgetKey
  ) => TWorkspaceDashboardWidgetDefinition | undefined;
  getWidgetState: (workspaceSlug: string, itemId: string) => TWidgetDataState | undefined;
  fetchWidgets: (workspaceSlug: string) => Promise<TWorkspaceDashboardWidgetDefinition[]>;
  fetchLayout: (workspaceSlug: string) => Promise<TWorkspaceDashboardLayout>;
  /** Loads one layout item's data; errors are kept in its state, not thrown. */
  fetchWidgetData: (workspaceSlug: string, item: TWorkspaceDashboardLayoutItem, refresh?: boolean) => Promise<void>;
  addWidget: (workspaceSlug: string, key: TWorkspaceDashboardWidgetKey) => Promise<TWorkspaceDashboardLayoutItem>;
  removeWidget: (workspaceSlug: string, itemId: string) => Promise<void>;
  moveWidget: (workspaceSlug: string, itemId: string, direction: -1 | 1) => Promise<void>;
  resizeWidget: (workspaceSlug: string, itemId: string, size: TWorkspaceDashboardWidgetSize) => Promise<void>;
  updateWidgetParams: (workspaceSlug: string, itemId: string, params: TWorkspaceDashboardWidgetParams) => Promise<void>;
  resetLayout: (workspaceSlug: string) => Promise<TWorkspaceDashboardLayout>;
}

const dataKey = (workspaceSlug: string, itemId: string) => `${workspaceSlug}/${itemId}`;

const newId = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID().replace(/-/g, "")
    : `w${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

/** Parameters without empty values, so a cleared control stores nothing. */
export const cleanParams = (params: TWorkspaceDashboardWidgetParams): TWorkspaceDashboardWidgetParams => {
  const cleaned: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === "") continue;
    if (Array.isArray(value) && value.length === 0) continue;
    cleaned[name] = value;
  }
  return cleaned as TWorkspaceDashboardWidgetParams;
};

/**
 * The workspace dashboard: the widget catalogue, the user's own layout, and each widget's data. Layout changes are
 * shown at once and saved to the server; a refused save puts the layout back and throws for the caller to show.
 */
export class WorkspaceDashboardStore implements IWorkspaceDashboardStore {
  widgetsMap: Record<string, TWorkspaceDashboardWidgetDefinition[]> = {};
  layoutMap: Record<string, TWorkspaceDashboardLayout> = {};
  dataMap: Record<string, TWidgetDataState> = {};

  private service: TWorkspaceDashboardStoreService;
  // The newest data request per widget: an older answer that arrives later is dropped.
  private dataRequests: Record<string, number> = {};
  // The newest layout save per workspace: only its answer (or failure) updates the layout.
  private saves: Record<string, number> = {};

  constructor(options: { service?: TWorkspaceDashboardStoreService } = {}) {
    makeObservable<WorkspaceDashboardStore, "setLayout">(this, {
      widgetsMap: observable,
      layoutMap: observable,
      dataMap: observable,
      fetchWidgets: action,
      fetchLayout: action,
      fetchWidgetData: action,
      addWidget: action,
      removeWidget: action,
      moveWidget: action,
      resizeWidget: action,
      updateWidgetParams: action,
      resetLayout: action,
      setLayout: action,
    });
    this.service = options.service ?? new WorkspaceDashboardService();
  }

  getWidgetDefinition = (workspaceSlug: string, key: TWorkspaceDashboardWidgetKey) =>
    this.widgetsMap[workspaceSlug]?.find((widget) => widget.key === key);

  getWidgetState = (workspaceSlug: string, itemId: string) => this.dataMap[dataKey(workspaceSlug, itemId)];

  fetchWidgets = async (workspaceSlug: string) => {
    const widgets = await this.service.listWidgets(workspaceSlug);
    runInAction(() => {
      this.widgetsMap[workspaceSlug] = widgets;
    });
    return widgets;
  };

  fetchLayout = async (workspaceSlug: string) => {
    const layout = await this.service.getLayout(workspaceSlug);
    runInAction(() => {
      this.layoutMap[workspaceSlug] = layout;
    });
    return layout;
  };

  fetchWidgetData = async (workspaceSlug: string, item: TWorkspaceDashboardLayoutItem, refresh = false) => {
    const key = dataKey(workspaceSlug, item.id);
    const requestId = (this.dataRequests[key] ?? 0) + 1;
    this.dataRequests[key] = requestId;
    const previous = this.dataMap[key];
    this.dataMap[key] = { status: "loading", data: previous?.data };
    try {
      const data = await this.service.getWidgetData(workspaceSlug, item.widget, item.params, refresh);
      if (this.dataRequests[key] !== requestId) return;
      runInAction(() => {
        this.dataMap[key] = { status: "ready", data };
      });
    } catch (error) {
      if (this.dataRequests[key] !== requestId) return;
      runInAction(() => {
        this.dataMap[key] = { status: "error", error: error as Error };
      });
    }
  };

  addWidget = async (workspaceSlug: string, key: TWorkspaceDashboardWidgetKey) => {
    const definition = this.getWidgetDefinition(workspaceSlug, key);
    const item: TWorkspaceDashboardLayoutItem = {
      id: newId(),
      widget: key,
      size: definition?.default_size ?? "M",
      params: {},
    };
    await this.change(workspaceSlug, (widgets) => [...widgets, item]);
    return item;
  };

  removeWidget = (workspaceSlug: string, itemId: string) =>
    this.change(workspaceSlug, (widgets) => widgets.filter((item) => item.id !== itemId));

  moveWidget = (workspaceSlug: string, itemId: string, direction: -1 | 1) =>
    this.change(workspaceSlug, (widgets) => {
      const from = widgets.findIndex((item) => item.id === itemId);
      const to = from + direction;
      if (from < 0 || to < 0 || to >= widgets.length) return widgets;
      const next = [...widgets];
      [next[from], next[to]] = [next[to], next[from]];
      return next;
    });

  resizeWidget = (workspaceSlug: string, itemId: string, size: TWorkspaceDashboardWidgetSize) =>
    this.change(workspaceSlug, (widgets) => widgets.map((item) => (item.id === itemId ? { ...item, size } : item)));

  updateWidgetParams = (workspaceSlug: string, itemId: string, params: TWorkspaceDashboardWidgetParams) =>
    this.change(workspaceSlug, (widgets) =>
      widgets.map((item) => (item.id === itemId ? { ...item, params: cleanParams(params) } : item))
    );

  resetLayout = async (workspaceSlug: string) => {
    const saveId = (this.saves[workspaceSlug] ?? 0) + 1;
    this.saves[workspaceSlug] = saveId;
    const layout = await this.service.resetLayout(workspaceSlug);
    if (this.saves[workspaceSlug] === saveId) this.setLayout(workspaceSlug, layout);
    return layout;
  };

  private setLayout(workspaceSlug: string, layout: TWorkspaceDashboardLayout) {
    this.layoutMap[workspaceSlug] = layout;
  }

  /** Shows `update(widgets)` at once, then saves it; a refused save restores what was there and throws. */
  private async change(
    workspaceSlug: string,
    update: (widgets: TWorkspaceDashboardLayoutItem[]) => TWorkspaceDashboardLayoutItem[]
  ): Promise<void> {
    const before = this.layoutMap[workspaceSlug] ?? { widgets: [], is_default: true, updated_at: null };
    const widgets = update(before.widgets);
    if (widgets === before.widgets) return;
    const saveId = (this.saves[workspaceSlug] ?? 0) + 1;
    this.saves[workspaceSlug] = saveId;
    this.setLayout(workspaceSlug, { ...before, widgets, is_default: false });
    try {
      const saved = await this.service.saveLayout(workspaceSlug, widgets);
      if (this.saves[workspaceSlug] === saveId) this.setLayout(workspaceSlug, saved);
    } catch (error) {
      if (this.saves[workspaceSlug] === saveId) this.setLayout(workspaceSlug, before);
      throw error;
    }
  }
}
