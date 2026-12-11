/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { observer } from "mobx-react";
import { useParams } from "next/navigation";
import { useTranslation } from "@plane/i18n";
// components
import { NotAuthorizedView } from "@/components/auth-screens/not-authorized-view";
import { PageHead } from "@/components/core/page-title";
import { MilestonesList } from "@/components/milestones/milestones-list";
import { useProjectPlanningAccess } from "@/components/planning/helpers";

const ProjectMilestonesPage = observer(function ProjectMilestonesPage() {
  const { workspaceSlug, projectId } = useParams();
  const { t } = useTranslation();
  const slug = workspaceSlug?.toString();
  const id = projectId?.toString();
  const { isLoaded, canRead } = useProjectPlanningAccess(slug, id);

  if (isLoaded && !canRead) return <NotAuthorizedView className="h-auto" />;

  return (
    <>
      <PageHead title={t("project_milestones.title")} />
      <div className="relative h-full w-full overflow-y-auto px-page-x py-6">
        {slug && id && canRead && <MilestonesList key={id} workspaceSlug={slug} projectId={id} />}
      </div>
    </>
  );
});

export default ProjectMilestonesPage;
