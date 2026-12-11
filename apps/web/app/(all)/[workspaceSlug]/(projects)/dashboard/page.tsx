/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { observer } from "mobx-react";
import { useParams } from "next/navigation";
import { Navigate } from "react-router";
import { EUserPermissions, EUserPermissionsLevel } from "@plane/constants";
import { useTranslation } from "@plane/i18n";
import { PageHead } from "@/components/core/page-title";
import { WorkspaceDashboardRoot } from "@/components/workspace-dashboard/root";
import { useUserPermissions } from "@/hooks/store/user";

const WorkspaceDashboardPage = observer(function WorkspaceDashboardPage() {
  const { workspaceSlug } = useParams();
  const { t } = useTranslation();
  const { allowPermissions } = useUserPermissions();
  const slug = workspaceSlug?.toString();
  const canView = allowPermissions(
    [EUserPermissions.ADMIN, EUserPermissions.MEMBER],
    EUserPermissionsLevel.WORKSPACE,
    slug
  );

  // Guests have no dashboard (the API refuses them, as for analytics): send them home.
  if (slug && !canView) return <Navigate to={`/${slug}/`} replace />;

  return (
    <>
      <PageHead title={t("workspace_dashboard.title")} />
      <div className="vertical-scrollbar scrollbar-md h-full w-full overflow-y-auto">
        {slug && <WorkspaceDashboardRoot workspaceSlug={slug} />}
      </div>
    </>
  );
});

export default WorkspaceDashboardPage;
