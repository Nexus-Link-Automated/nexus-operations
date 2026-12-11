/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useState } from "react";
import { observer } from "mobx-react";
// plane imports
import { EUserPermissions, EUserPermissionsLevel } from "@plane/constants";
import { useTranslation } from "@plane/i18n";
import { cn } from "@plane/utils";
// components
import { NotAuthorizedView } from "@/components/auth-screens/not-authorized-view";
import { PageHead } from "@/components/core/page-title";
import { SettingsContentWrapper } from "@/components/settings/content-wrapper";
import { SettingsHeading } from "@/components/settings/heading";
import { SlaPoliciesSection } from "@/components/sla/policies-section";
import { SlaReport } from "@/components/sla/report";
// hooks
import { useWorkspace } from "@/hooks/store/use-workspace";
import { useUserPermissions } from "@/hooks/store/user";
// local imports
import type { Route } from "./+types/page";
import { SlaPoliciesWorkspaceSettingsHeader } from "./header";

type TTab = "policies" | "report";

function SlaPoliciesSettingsPage({ params }: Route.ComponentProps) {
  const { workspaceSlug } = params;
  const { t } = useTranslation();
  const [tab, setTab] = useState<TTab>("policies");
  // store hooks
  const { workspaceUserInfo, allowPermissions } = useUserPermissions();
  const { currentWorkspace } = useWorkspace();
  // derived values: admins manage policies and read the report; members read the policies; guests nothing.
  const isAdmin = allowPermissions([EUserPermissions.ADMIN], EUserPermissionsLevel.WORKSPACE);
  const isMember = allowPermissions([EUserPermissions.ADMIN, EUserPermissions.MEMBER], EUserPermissionsLevel.WORKSPACE);
  const pageTitle = currentWorkspace?.name ? `${currentWorkspace.name} - ${t("sla.settings.title")}` : undefined;

  if (workspaceUserInfo && !isMember) {
    return <NotAuthorizedView section="settings" className="h-auto" />;
  }

  return (
    <SettingsContentWrapper header={<SlaPoliciesWorkspaceSettingsHeader />}>
      <PageHead title={pageTitle} />
      <div className="flex w-full flex-col gap-6">
        <SettingsHeading title={t("sla.settings.title")} description={t("sla.settings.description")} />
        {isAdmin && (
          <div role="tablist" className="flex gap-2">
            {(["policies", "report"] as TTab[]).map((key) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={tab === key}
                className={cn(
                  "rounded-md px-3 py-1.5 text-body-xs-medium",
                  tab === key ? "bg-layer-2 text-primary" : "text-tertiary hover:text-primary"
                )}
                onClick={() => setTab(key)}
              >
                {t(`sla.settings.tab_${key}`)}
              </button>
            ))}
          </div>
        )}
        {isMember && (tab === "policies" || !isAdmin) && (
          <SlaPoliciesSection
            key={workspaceSlug}
            workspaceSlug={workspaceSlug}
            canManage={isAdmin}
            {...(currentWorkspace?.timezone ? { defaultTimezone: currentWorkspace.timezone } : {})}
          />
        )}
        {isAdmin && tab === "report" && <SlaReport key={workspaceSlug} workspaceSlug={workspaceSlug} />}
      </div>
    </SettingsContentWrapper>
  );
}

export default observer(SlaPoliciesSettingsPage);
