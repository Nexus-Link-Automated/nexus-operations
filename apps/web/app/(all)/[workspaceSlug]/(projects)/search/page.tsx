/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useTranslation } from "@plane/i18n";
// components
import { PageHead } from "@/components/core/page-title";
import { WorkspaceSearchRoot } from "@/components/workspace-search/root";
import type { Route } from "./+types/page";

function WorkspaceSearchPage({ params }: Route.ComponentProps) {
  const { workspaceSlug } = params;
  const { t } = useTranslation();

  return (
    <>
      <PageHead title={t("workspace_search.title")} />
      <div className="relative h-full w-full overflow-hidden overflow-y-auto">
        <WorkspaceSearchRoot workspaceSlug={workspaceSlug} />
      </div>
    </>
  );
}

export default WorkspaceSearchPage;
