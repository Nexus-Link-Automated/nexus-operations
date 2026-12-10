/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { observer } from "mobx-react";
// plane imports
import { useTranslation } from "@plane/i18n";
// components
import { NotAuthorizedView } from "@/components/auth-screens/not-authorized-view";
import { PageHead } from "@/components/core/page-title";
import { MyUsage } from "@/components/usage/my-usage";
// hooks
import { useUser } from "@/hooks/store/user";
// local imports
import type { Route } from "./+types/page";

/** Your own usage. Only on your own profile: nobody else's usage is shown here, admins included (they have Settings). */
function ProfileUsagePage({ params }: Route.ComponentProps) {
  const { workspaceSlug, userId } = params;
  const { t } = useTranslation();
  const { data: currentUser } = useUser();

  if (currentUser && currentUser.id !== userId) return <NotAuthorizedView section="general" className="h-auto" />;

  return (
    <>
      <PageHead title={t("usage.my.title")} />
      <div className="flex h-full w-full flex-col gap-4 overflow-y-auto px-page-x py-5">
        <div className="flex flex-col gap-1">
          <h2 className="text-h5-medium text-primary">{t("usage.my.title")}</h2>
          <p className="text-caption-md-regular text-tertiary">{t("usage.my.description")}</p>
        </div>
        {currentUser && <MyUsage workspaceSlug={workspaceSlug} />}
      </div>
    </>
  );
}

export default observer(ProfileUsagePage);
