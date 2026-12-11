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
import { MilestoneDetail } from "@/components/milestones/milestone-detail";
import { useProjectPlanningAccess } from "@/components/planning/helpers";
// hooks
import { useMilestone } from "@/hooks/store/use-milestone";

const ProjectMilestonePage = observer(function ProjectMilestonePage() {
  const { workspaceSlug, projectId, milestoneId } = useParams();
  const { t } = useTranslation();
  const slug = workspaceSlug?.toString();
  const project = projectId?.toString();
  const id = milestoneId?.toString();
  const { isLoaded, canRead } = useProjectPlanningAccess(slug, project);
  const { getMilestone } = useMilestone();

  if (isLoaded && !canRead) return <NotAuthorizedView className="h-auto" />;

  return (
    <>
      <PageHead title={getMilestone(id)?.title ?? t("project_milestones.title")} />
      <div className="relative h-full w-full overflow-y-auto px-page-x py-6">
        {slug && project && id && canRead && (
          <MilestoneDetail key={id} workspaceSlug={slug} projectId={project} milestoneId={id} />
        )}
      </div>
    </>
  );
});

export default ProjectMilestonePage;
