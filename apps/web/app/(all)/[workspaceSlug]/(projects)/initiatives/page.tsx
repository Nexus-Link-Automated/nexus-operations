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
import { InitiativesList } from "@/components/initiatives/initiatives-list";
import { useWorkspacePlanningAccess } from "@/components/planning/helpers";

const WorkspaceInitiativesPage = observer(function WorkspaceInitiativesPage() {
  const { workspaceSlug } = useParams();
  const { t } = useTranslation();
  const slug = workspaceSlug?.toString();
  const { isLoaded, canRead } = useWorkspacePlanningAccess(slug);

  if (isLoaded && !canRead) return <NotAuthorizedView className="h-auto" />;

  return (
    <>
      <PageHead title={t("initiatives.title")} />
      <div className="relative h-full w-full overflow-y-auto px-page-x py-6">
        {slug && canRead && <InitiativesList key={slug} workspaceSlug={slug} />}
      </div>
    </>
  );
});

export default WorkspaceInitiativesPage;
