/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { observer } from "mobx-react";
import { useTranslation } from "@plane/i18n";
// components
import { WorkItemTypesSettings } from "@/components/work-item-schema/settings/types-settings";
import { WorkItemSchemaSettingsPage } from "@/components/work-item-schema/settings/settings-page";
// local imports
import type { Route } from "./+types/page";

function WorkItemTypesSettingsPage({ params }: Route.ComponentProps) {
  const { workspaceSlug, projectId } = params;
  const { t } = useTranslation();
  return (
    <WorkItemSchemaSettingsPage
      workspaceSlug={workspaceSlug}
      projectId={projectId}
      tab="work_item_types"
      title={t("work_item_schema.settings.types.title")}
      description={t("work_item_schema.settings.types.description")}
    >
      <WorkItemTypesSettings key={projectId} workspaceSlug={workspaceSlug} projectId={projectId} />
    </WorkItemSchemaSettingsPage>
  );
}

export default observer(WorkItemTypesSettingsPage);
