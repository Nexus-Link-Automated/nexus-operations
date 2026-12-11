/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useState } from "react";
import { observer } from "mobx-react";
// plane imports
import { Tab, Tabs, TabsList, TabsPanel } from "@makeplane/propel/components/tabs";
import { useTranslation } from "@plane/i18n";
// local imports
import { MyTime } from "./my-time";
import { ProjectTimeReport } from "./project-time-report";

type Props = {
  workspaceSlug: string;
  /** Opens the project report on this project (`?project=<id>`). */
  initialProjectId?: string;
};

type TTimeTab = "mine" | "report";

/** The workspace Time screen: the user's own time, and a project's time report. */
export const TimeTrackingScreen = observer(function TimeTrackingScreen({ workspaceSlug, initialProjectId }: Props) {
  const { t } = useTranslation();
  const [tab, setTab] = useState<TTimeTab>(initialProjectId ? "report" : "mine");

  return (
    <Tabs variant="underline" value={tab} onValueChange={(value) => setTab(value as TTimeTab)}>
      <TabsList>
        <Tab value="mine" label={t("time_logs.tabs.mine")} />
        <Tab value="report" label={t("time_logs.tabs.report")} />
      </TabsList>
      <TabsPanel value="mine">
        <div className="pt-5">
          <MyTime workspaceSlug={workspaceSlug} />
        </div>
      </TabsPanel>
      <TabsPanel value="report">
        <div className="pt-5">
          <ProjectTimeReport workspaceSlug={workspaceSlug} initialProjectId={initialProjectId} />
        </div>
      </TabsPanel>
    </Tabs>
  );
});
