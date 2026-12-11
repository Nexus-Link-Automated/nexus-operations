/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { ISearchIssueResponse, TProjectIssuesSearchParams, TStateGroups } from "@plane/types";
// components
import { ExistingIssuesListModal } from "@/components/core/modals/existing-issues-list-modal";
// services
import { WorkspaceService } from "@/services/workspace.service";

const workspaceService = new WorkspaceService();

type Props = {
  workspaceSlug: string;
  /** Searches only this project (milestones); left out, every project the user can see (releases, initiatives). */
  projectId?: string;
  isOpen: boolean;
  onClose: () => void;
  /** Work items already linked: left out of the results. */
  linkedIds: string[];
  /** Links the picked work items; a refusal is the caller's to show. */
  onSubmit: (workItemIds: string[]) => Promise<void>;
};

/** Picks existing work items to add to a release, milestone or initiative. */
export function PlanningLinkWorkItemsModal({ workspaceSlug, projectId, isOpen, onClose, linkedIds, onSubmit }: Props) {
  const searchWorkspace = async (params: TProjectIssuesSearchParams): Promise<ISearchIssueResponse[]> => {
    const found = await workspaceService.searchWorkspace(workspaceSlug, {
      search: params.search ?? "",
      workspace_search: true,
    });
    // oxlint-disable-next-line oxc/no-map-spread -- the search rows lack fields the picker's type has
    return (found?.results?.issue ?? []).map((issue) => ({
      ...issue,
      project__name: "",
      start_date: null,
      state__color: "",
      state__group: "backlog" as TStateGroups,
      state__name: "",
    }));
  };

  return (
    <ExistingIssuesListModal
      workspaceSlug={workspaceSlug}
      projectId={projectId}
      isOpen={isOpen}
      handleClose={onClose}
      searchParams={{}}
      shouldHideIssue={(issue) => linkedIds.includes(issue.id)}
      workItemSearchServiceCallback={projectId ? undefined : searchWorkspace}
      handleOnSubmit={(items) => onSubmit(items.map((item) => item.id))}
    />
  );
}
