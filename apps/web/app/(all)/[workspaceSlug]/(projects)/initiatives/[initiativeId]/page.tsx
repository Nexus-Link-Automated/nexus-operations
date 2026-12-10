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
import { InitiativeDetail } from "@/components/initiatives/initiative-detail";
import { useWorkspacePlanningAccess } from "@/components/planning/helpers";
// hooks
import { useInitiative } from "@/hooks/store/use-initiative";

const WorkspaceInitiativePage = observer(function WorkspaceInitiativePage() {
  const { workspaceSlug, initiativeId } = useParams();
  const { t } = useTranslation();
  const slug = workspaceSlug?.toString();
  const id = initiativeId?.toString();
  const { isLoaded, canRead } = useWorkspacePlanningAccess(slug);
  const { getInitiative } = useInitiative();

  if (isLoaded && !canRead) return <NotAuthorizedView className="h-auto" />;

  return (
    <>
      <PageHead title={getInitiative(id)?.name ?? t("initiatives.title")} />
      <div className="relative h-full w-full overflow-y-auto px-page-x py-6">
        {slug && id && canRead && <InitiativeDetail key={id} workspaceSlug={slug} initiativeId={id} />}
      </div>
    </>
  );
});

export default WorkspaceInitiativePage;
