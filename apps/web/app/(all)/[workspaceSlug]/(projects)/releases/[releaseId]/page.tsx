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
import { ReleaseDetail } from "@/components/releases/release-detail";
import { useWorkspacePlanningAccess } from "@/components/planning/helpers";
// hooks
import { useRelease } from "@/hooks/store/use-release";

const WorkspaceReleasePage = observer(function WorkspaceReleasePage() {
  const { workspaceSlug, releaseId } = useParams();
  const { t } = useTranslation();
  const slug = workspaceSlug?.toString();
  const id = releaseId?.toString();
  const { isLoaded, canRead } = useWorkspacePlanningAccess(slug);
  const { getRelease } = useRelease();

  if (isLoaded && !canRead) return <NotAuthorizedView className="h-auto" />;

  return (
    <>
      <PageHead title={getRelease(id)?.name ?? t("releases.title")} />
      <div className="relative h-full w-full overflow-y-auto px-page-x py-6">
        {slug && id && canRead && <ReleaseDetail key={id} workspaceSlug={slug} releaseId={id} />}
      </div>
    </>
  );
});

export default WorkspaceReleasePage;
