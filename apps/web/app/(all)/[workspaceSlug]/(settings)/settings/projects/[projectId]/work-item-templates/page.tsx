/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { observer } from "mobx-react";
import { useTranslation } from "@plane/i18n";
// components
import { WorkItemTemplatesSettings } from "@/components/work-item-schema/settings/templates-settings";
import { WorkItemSchemaSettingsPage } from "@/components/work-item-schema/settings/settings-page";
// local imports
import type { Route } from "./+types/page";

function WorkItemTemplatesSettingsPage({ params }: Route.ComponentProps) {
  const { workspaceSlug, projectId } = params;
  const { t } = useTranslation();
  return (
    <WorkItemSchemaSettingsPage
      workspaceSlug={workspaceSlug}
      projectId={projectId}
      tab="work_item_templates"
      title={t("work_item_schema.settings.templates.title")}
      description={t("work_item_schema.settings.templates.description")}
    >
      <WorkItemTemplatesSettings key={projectId} workspaceSlug={workspaceSlug} projectId={projectId} />
    </WorkItemSchemaSettingsPage>
  );
}

export default observer(WorkItemTemplatesSettingsPage);
