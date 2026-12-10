/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useId, useState } from "react";
import type { ReactNode } from "react";
import { observer } from "mobx-react";
import { useTheme } from "next-themes";
import { Button } from "@makeplane/propel/components/button";
import { Icon } from "@makeplane/propel/components/icon";
import { IconButton } from "@makeplane/propel/components/icon-button";
import {
  ChevronDownOutline,
  ChevronUpOutline,
  CloseOutline,
  RefreshOutline,
  TableOutline,
  AnalyticsOutline,
} from "@makeplane/propel/icons";
import { Loader } from "@plane/blocks/skeleton";
import { setToast } from "@plane/blocks/toast";
import { useTranslation } from "@plane/i18n";
import type {
  TWorkspaceDashboardLayoutItem,
  TWorkspaceDashboardRange,
  TWorkspaceDashboardWidgetDefinition,
  TWorkspaceDashboardWidgetParams,
  TWorkspaceDashboardWidgetSize,
} from "@plane/types";
import { cn } from "@plane/utils";
import { useWorkspaceDashboard } from "@/hooks/store/use-workspace-dashboard";
import { SIZE_CLASS, isDarkTheme, isEmpty, singleProject } from "./helpers";
import { WidgetChart } from "./widget-chart";
import { CustomerHealthTable, WidgetRowsTable, WidgetSummary } from "./widget-details";

export type TProjectOption = { id: string; name: string };

type Props = {
  workspaceSlug: string;
  item: TWorkspaceDashboardLayoutItem;
  definition: TWorkspaceDashboardWidgetDefinition | undefined;
  projects: TProjectOption[];
  isFirst: boolean;
  isLast: boolean;
};

const SELECT_CLASS =
  "h-7 rounded-md border border-subtle bg-surface-1 px-2 text-caption-sm-regular text-secondary focus:outline-none focus-visible:ring-1 focus-visible:ring-accent-strong";

export const WidgetCard = observer(function WidgetCard(props: Props) {
  const { workspaceSlug, item, definition, projects, isFirst, isLast } = props;
  const { t } = useTranslation();
  const { resolvedTheme } = useTheme();
  const store = useWorkspaceDashboard();
  const state = store.getWidgetState(workspaceSlug, item.id);
  const [asTable, setAsTable] = useState(false);
  const titleId = useId();
  const title = t(`workspace_dashboard.widgets.${item.widget}.title`);
  const paramNames = new Set(definition?.params.map((param) => param.name) ?? []);
  const groupBy = definition?.params.find((param) => param.name === "group_by");
  const range = definition?.params.find((param) => param.name === "range");
  const limit = definition?.params.find((param) => param.name === "limit");
  const paramsKey = JSON.stringify(item.params);

  useEffect(() => {
    void store.fetchWidgetData(workspaceSlug, item);
    // Reload when the widget or its parameters change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspaceSlug, item.id, item.widget, paramsKey]);

  const run = async (change: () => Promise<void>) => {
    try {
      await change();
    } catch {
      setToast({ type: "error", title: t("workspace_dashboard.states.save_failed") });
    }
  };
  const setParams = (params: TWorkspaceDashboardWidgetParams) =>
    run(() => store.updateWidgetParams(workspaceSlug, item.id, { ...item.params, ...params }));

  const data = state?.data;
  const sizes: TWorkspaceDashboardWidgetSize[] = definition?.sizes ?? ["S", "M", "L"];

  let body: ReactNode;
  if (state?.status === "error") {
    body = (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 py-6 text-center" role="alert">
        <p className="text-body-xs-regular text-danger-primary">{t("workspace_dashboard.states.error")}</p>
        <Button
          variant="secondary"
          size="sm"
          stretch="auto"
          label={t("workspace_dashboard.actions.retry")}
          onClick={() => void store.fetchWidgetData(workspaceSlug, item, true)}
        />
      </div>
    );
  } else if (!data) {
    body = (
      <div
        className="flex flex-1 flex-col gap-2 py-2"
        aria-busy="true"
        aria-label={t("workspace_dashboard.states.loading")}
      >
        <Loader className="flex flex-col gap-2">
          <Loader.Item height="24px" width="40%" />
          <Loader.Item height="160px" />
        </Loader>
      </div>
    );
  } else if (isEmpty(data)) {
    body = (
      <>
        <WidgetSummary data={data} />
        <p className="flex flex-1 items-center justify-center py-6 text-body-xs-regular text-tertiary">
          {t("workspace_dashboard.states.empty")}
        </p>
      </>
    );
  } else if (data.widget === "customer_health") {
    body = (
      <>
        <WidgetSummary data={data} />
        <div className="vertical-scrollbar scrollbar-sm min-h-0 overflow-auto">
          <CustomerHealthTable data={data} title={title} />
        </div>
      </>
    );
  } else {
    body = (
      <>
        <WidgetSummary data={data} />
        <div className={cn("min-h-0", asTable ? "max-h-72 overflow-auto" : "h-64")}>
          <WidgetChart title={title} data={data} asTable={asTable} dark={isDarkTheme(resolvedTheme)} />
        </div>
        <WidgetRowsTable data={data} title={title} />
      </>
    );
  }

  return (
    <section
      aria-labelledby={titleId}
      data-testid="dashboard-widget"
      data-widget={item.widget}
      className={cn(
        "col-span-12 flex min-w-0 flex-col gap-3 rounded-lg border border-subtle bg-surface-1 p-4",
        SIZE_CLASS[item.size]
      )}
    >
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 id={titleId} className="truncate text-body-sm-semibold text-primary">
            {title}
          </h3>
          <p className="text-caption-sm-regular text-tertiary">
            {t(`workspace_dashboard.widgets.${item.widget}.description`)}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          {data && data.chart !== "table" && !isEmpty(data) && (
            <IconButton
              variant="ghost"
              size="sm"
              icon={<Icon icon={asTable ? AnalyticsOutline : TableOutline} />}
              aria-label={t(
                asTable ? "workspace_dashboard.actions.show_chart" : "workspace_dashboard.actions.show_table"
              )}
              aria-pressed={asTable}
              onClick={() => setAsTable((value) => !value)}
            />
          )}
          <IconButton
            variant="ghost"
            size="sm"
            icon={<Icon icon={RefreshOutline} />}
            aria-label={t("workspace_dashboard.actions.refresh")}
            onClick={() => void store.fetchWidgetData(workspaceSlug, item, true)}
          />
          <IconButton
            variant="ghost"
            size="sm"
            icon={<Icon icon={ChevronUpOutline} />}
            aria-label={t("workspace_dashboard.actions.move_up")}
            disabled={isFirst}
            onClick={() => void run(() => store.moveWidget(workspaceSlug, item.id, -1))}
          />
          <IconButton
            variant="ghost"
            size="sm"
            icon={<Icon icon={ChevronDownOutline} />}
            aria-label={t("workspace_dashboard.actions.move_down")}
            disabled={isLast}
            onClick={() => void run(() => store.moveWidget(workspaceSlug, item.id, 1))}
          />
          <IconButton
            variant="ghost"
            size="sm"
            icon={<Icon icon={CloseOutline} />}
            aria-label={t("workspace_dashboard.actions.remove")}
            onClick={() => void run(() => store.removeWidget(workspaceSlug, item.id))}
          />
        </div>
      </header>

      <div
        className="flex flex-wrap items-center gap-2"
        role="group"
        aria-label={t("workspace_dashboard.actions.settings")}
      >
        {range && range.type === "choice" && (
          <select
            className={SELECT_CLASS}
            aria-label={t("workspace_dashboard.params.range")}
            value={item.params.range ?? range.default}
            onChange={(event) =>
              void setParams({
                range: event.target.value as TWorkspaceDashboardRange,
                date_from: undefined,
                date_to: undefined,
              })
            }
          >
            {range.choices.map((choice) => (
              <option key={choice} value={choice}>
                {t(`workspace_dashboard.params.ranges.${choice}`)}
              </option>
            ))}
          </select>
        )}
        {paramNames.has("project_ids") && (
          <select
            className={cn(SELECT_CLASS, "max-w-[12rem]")}
            aria-label={t("workspace_dashboard.params.project")}
            value={singleProject(item.params.project_ids)}
            onChange={(event) => void setParams({ project_ids: event.target.value ? [event.target.value] : [] })}
          >
            <option value="">{t("workspace_dashboard.params.all_projects")}</option>
            {projects.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
          </select>
        )}
        {groupBy && groupBy.type === "choice" && groupBy.choices.length > 1 && (
          <select
            className={SELECT_CLASS}
            aria-label={t("workspace_dashboard.params.group_by")}
            value={item.params.group_by ?? groupBy.default}
            onChange={(event) => void setParams({ group_by: event.target.value })}
          >
            {groupBy.choices.map((choice) => (
              <option key={choice} value={choice}>
                {t(`workspace_dashboard.params.group_by_options.${choice}`)}
              </option>
            ))}
          </select>
        )}
        {limit && limit.type === "integer" && (
          <select
            className={SELECT_CLASS}
            aria-label={t("workspace_dashboard.params.limit")}
            value={item.params.limit ?? limit.default}
            onChange={(event) => void setParams({ limit: Number(event.target.value) })}
          >
            {[5, 10, 20, 50]
              .filter((count) => count >= limit.min && count <= limit.max)
              .map((count) => (
                <option key={count} value={count}>
                  {t("workspace_dashboard.params.limit_value", { count })}
                </option>
              ))}
          </select>
        )}
        <select
          className={SELECT_CLASS}
          aria-label={t("workspace_dashboard.actions.size")}
          value={item.size}
          onChange={(event) =>
            void run(() =>
              store.resizeWidget(workspaceSlug, item.id, event.target.value as TWorkspaceDashboardWidgetSize)
            )
          }
        >
          {sizes.map((size) => (
            <option key={size} value={size}>
              {t(`workspace_dashboard.sizes.${size}`)}
            </option>
          ))}
        </select>
      </div>

      {body}
    </section>
  );
});
