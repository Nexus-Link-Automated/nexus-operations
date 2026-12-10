/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { observer } from "mobx-react";
import { Button } from "@makeplane/propel/components/button";
import { Icon } from "@makeplane/propel/components/icon";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@makeplane/propel/components/menu";
import { DashboardsOutline, PlusCircleOutline } from "@makeplane/propel/icons";
import { ConfirmDialog } from "@plane/blocks/dialog";
import { Loader } from "@plane/blocks/skeleton";
import { setToast } from "@plane/blocks/toast";
import { useTranslation } from "@plane/i18n";
import { useProject } from "@/hooks/store/use-project";
import { useWorkspaceDashboard } from "@/hooks/store/use-workspace-dashboard";
import type { TProjectOption } from "./widget-card";
import { WidgetCard } from "./widget-card";

type Props = { workspaceSlug: string };

/** The user's dashboard: their widgets in a 12-column grid, with add, reorder, resize, remove and reset. */
export const WorkspaceDashboardRoot = observer(function WorkspaceDashboardRoot({ workspaceSlug }: Props) {
  const { t } = useTranslation();
  const store = useWorkspaceDashboard();
  const { joinedProjectIds, getPartialProjectById } = useProject();
  const [loadFailed, setLoadFailed] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [resetting, setResetting] = useState(false);
  const layout = store.layoutMap[workspaceSlug];
  const widgets = store.widgetsMap[workspaceSlug];

  const load = useCallback(async () => {
    setLoadFailed(false);
    try {
      await Promise.all([store.fetchWidgets(workspaceSlug), store.fetchLayout(workspaceSlug)]);
    } catch {
      setLoadFailed(true);
    }
  }, [store, workspaceSlug]);

  useEffect(() => {
    void load();
  }, [load]);

  const projects: TProjectOption[] = useMemo(
    () =>
      (joinedProjectIds ?? [])
        .map((id) => ({ id, name: getPartialProjectById(id)?.name ?? "" }))
        .filter((project) => project.name),
    [joinedProjectIds, getPartialProjectById]
  );

  const run = async (change: () => Promise<unknown>) => {
    try {
      await change();
    } catch {
      setToast({ type: "error", title: t("workspace_dashboard.states.save_failed") });
    }
  };

  const reset = async () => {
    setResetting(true);
    try {
      await run(() => store.resetLayout(workspaceSlug));
    } finally {
      setResetting(false);
      setConfirmReset(false);
    }
  };

  if (loadFailed) {
    return (
      <div className="flex flex-col items-center gap-3 py-16 text-center" role="alert">
        <p className="text-body-sm-regular text-danger-primary">{t("workspace_dashboard.states.load_failed")}</p>
        <Button
          variant="secondary"
          size="md"
          stretch="auto"
          label={t("workspace_dashboard.actions.retry")}
          onClick={load}
        />
      </div>
    );
  }

  if (!layout || !widgets) {
    return (
      <div
        className="grid grid-cols-12 gap-4 p-4"
        aria-busy="true"
        aria-label={t("workspace_dashboard.states.loading")}
      >
        {[0, 1, 2, 3].map((n) => (
          <Loader key={n} className="col-span-12 lg:col-span-6">
            <Loader.Item height="320px" />
          </Loader>
        ))}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-body-xs-regular text-tertiary">{t("workspace_dashboard.description")}</p>
        <div className="flex items-center gap-2">
          {!layout.is_default && (
            <Button
              variant="ghost"
              size="md"
              stretch="auto"
              label={t("workspace_dashboard.reset_layout")}
              onClick={() => setConfirmReset(true)}
            />
          )}
          <ConfirmDialog
            isOpen={confirmReset}
            handleClose={() => setConfirmReset(false)}
            handleSubmit={reset}
            isSubmitting={resetting}
            variant="warning"
            title={t("workspace_dashboard.reset_layout")}
            content={t("workspace_dashboard.reset_confirm")}
            primaryButtonText={{
              default: t("workspace_dashboard.reset_layout"),
              loading: t("workspace_dashboard.reset_layout"),
            }}
          />
          <Menu>
            <MenuTrigger
              render={
                <Button
                  type="button"
                  variant="secondary"
                  size="md"
                  stretch="auto"
                  icon={<PlusCircleOutline />}
                  label={t("workspace_dashboard.add_widget")}
                  aria-label={t("workspace_dashboard.add_widget")}
                />
              }
            />
            <MenuContent side="bottom" align="end">
              {widgets.map((widget) => (
                <MenuItem
                  key={widget.key}
                  icon={<Icon icon={DashboardsOutline} />}
                  label={t(`workspace_dashboard.widgets.${widget.key}.title`)}
                  onClick={() => void run(() => store.addWidget(workspaceSlug, widget.key))}
                />
              ))}
            </MenuContent>
          </Menu>
        </div>
      </div>
      {layout.widgets.length === 0 ? (
        <p className="rounded-lg border border-subtle bg-surface-1 py-16 text-center text-body-sm-regular text-tertiary">
          {t("workspace_dashboard.no_widgets")}
        </p>
      ) : (
        <div className="grid grid-cols-12 gap-4">
          {layout.widgets.map((item, index) => (
            <WidgetCard
              key={item.id}
              workspaceSlug={workspaceSlug}
              item={item}
              definition={store.getWidgetDefinition(workspaceSlug, item.widget)}
              projects={projects}
              isFirst={index === 0}
              isLast={index === layout.widgets.length - 1}
            />
          ))}
        </div>
      )}
    </div>
  );
});
