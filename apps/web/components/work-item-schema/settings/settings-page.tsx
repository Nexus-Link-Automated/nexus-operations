/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { ReactNode } from "react";
import { observer } from "mobx-react";
// plane imports
import { PROJECT_SETTINGS } from "@plane/constants";
import { useTranslation } from "@plane/i18n";
import { Breadcrumbs } from "@plane/blocks/breadcrumb";
import type { TProjectSettingsTabs } from "@plane/types";
// components
import { NotAuthorizedView } from "@/components/auth-screens/not-authorized-view";
import { BreadcrumbLink } from "@/components/common/breadcrumb-link";
import { PageHead } from "@/components/core/page-title";
import { SettingsContentWrapper } from "@/components/settings/content-wrapper";
import { SettingsHeading } from "@/components/settings/heading";
import { SettingsPageHeader } from "@/components/settings/page-header";
import { PROJECT_SETTINGS_ICONS } from "@/components/settings/project/sidebar/item-icon";
// hooks
import { useProject } from "@/hooks/store/use-project";
import { useUserPermissions } from "@/hooks/store/user";
// local imports
import { useWorkItemSchemaAccess } from "../use-schema-access";

type Props = {
  workspaceSlug: string;
  projectId: string;
  tab: Extract<TProjectSettingsTabs, "work_item_types" | "work_item_templates" | "relation_types">;
  title: string;
  description: string;
  children: ReactNode;
};

/** The frame of the work item type, template and relation type settings pages; project members and admins only. */
export const WorkItemSchemaSettingsPage = observer(function WorkItemSchemaSettingsPage(props: Props) {
  const { workspaceSlug, projectId, tab, title, description, children } = props;
  const { t } = useTranslation();
  const { currentProjectDetails } = useProject();
  const { workspaceUserInfo } = useUserPermissions();
  // Members and admins, as the project settings sidebar offers it; guests read these through the work items.
  const { canEditValues: canOpen } = useWorkItemSchemaAccess(workspaceSlug, projectId);
  const Icon = PROJECT_SETTINGS_ICONS[tab];
  const pageTitle = currentProjectDetails?.name ? `${currentProjectDetails.name} - ${title}` : undefined;

  if (workspaceUserInfo && !canOpen) {
    return <NotAuthorizedView section="settings" isProjectView className="h-auto" />;
  }

  return (
    <SettingsContentWrapper
      header={
        <SettingsPageHeader
          leftItem={
            <div className="flex items-center gap-2">
              <Breadcrumbs>
                <Breadcrumbs.Item
                  component={
                    <BreadcrumbLink
                      label={t(PROJECT_SETTINGS[tab].i18n_label)}
                      icon={<Icon className="size-4 text-tertiary" />}
                    />
                  }
                />
              </Breadcrumbs>
            </div>
          }
        />
      }
    >
      <PageHead title={pageTitle} />
      <div className="flex w-full flex-col gap-6">
        <SettingsHeading title={title} description={description} />
        {children}
      </div>
    </SettingsContentWrapper>
  );
});
