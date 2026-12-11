/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { observer } from "mobx-react";
import { useParams, useSearchParams } from "next/navigation";
import { useTranslation } from "@plane/i18n";
// components
import { PageHead } from "@/components/core/page-title";
import { TimeTrackingScreen } from "@/components/time-tracking/time-tracking-screen";

const WorkspaceTimePage = observer(function WorkspaceTimePage() {
  const { workspaceSlug } = useParams();
  const searchParams = useSearchParams();
  const { t } = useTranslation();
  const slug = workspaceSlug?.toString();

  return (
    <>
      <PageHead title={t("time_logs.title")} />
      <div className="relative h-full w-full overflow-y-auto px-page-x py-6">
        {slug && (
          <TimeTrackingScreen
            key={slug}
            workspaceSlug={slug}
            initialProjectId={searchParams.get("project") ?? undefined}
          />
        )}
      </div>
    </>
  );
});

export default WorkspaceTimePage;
