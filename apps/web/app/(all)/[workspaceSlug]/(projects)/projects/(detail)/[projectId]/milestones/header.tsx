/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { observer } from "mobx-react";
import { useParams } from "next/navigation";
// plane imports
import { MilestoneOutline } from "@makeplane/propel/icons";
import { Breadcrumbs } from "@plane/blocks/breadcrumb";
import { Header } from "@plane/blocks/layout";
import { useTranslation } from "@plane/i18n";
// components
import { CommonProjectBreadcrumbs } from "@/components/breadcrumbs/common";
import { useProjectCrumbProps } from "@/components/breadcrumbs/use-project-crumb-props";
import { BreadcrumbLink } from "@/components/common/breadcrumb-link";
// hooks
import { useMilestone } from "@/hooks/store/use-milestone";
import { useProject } from "@/hooks/store/use-project";

export const ProjectMilestonesHeader = observer(function ProjectMilestonesHeader() {
  const { t } = useTranslation();
  const { workspaceSlug, projectId, milestoneId } = useParams();
  const projectCrumb = useProjectCrumbProps(workspaceSlug?.toString(), projectId?.toString());
  const { loader } = useProject();
  const { getMilestone } = useMilestone();
  const milestone = milestoneId ? getMilestone(milestoneId.toString()) : undefined;

  return (
    <Header>
      <Header.LeftItem>
        <Breadcrumbs isLoading={loader === "init-loader"}>
          <CommonProjectBreadcrumbs
            workspaceSlug={workspaceSlug?.toString()}
            projectId={projectId?.toString()}
            {...projectCrumb}
          />
          <Breadcrumbs.Item
            component={
              <BreadcrumbLink
                label={t("project_milestones.title")}
                href={`/${workspaceSlug}/projects/${projectId}/milestones/`}
                icon={<MilestoneOutline className="h-4 w-4 text-tertiary" />}
                isLast={!milestone}
              />
            }
            isLast={!milestone}
          />
          {milestone && <Breadcrumbs.Item component={<BreadcrumbLink label={milestone.title} isLast />} isLast />}
        </Breadcrumbs>
      </Header.LeftItem>
    </Header>
  );
});
