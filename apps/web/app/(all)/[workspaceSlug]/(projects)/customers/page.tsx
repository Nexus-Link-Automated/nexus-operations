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
import { CustomersList } from "@/components/customers/customers-list";
import { useCustomerAccess } from "@/components/customers/helpers";

const WorkspaceCustomersPage = observer(function WorkspaceCustomersPage() {
  const { workspaceSlug } = useParams();
  const { t } = useTranslation();
  const slug = workspaceSlug?.toString();
  const { isLoaded, canUse } = useCustomerAccess(slug);

  if (isLoaded && !canUse) return <NotAuthorizedView className="h-auto" />;

  return (
    <>
      <PageHead title={t("customers.title")} />
      <div className="relative h-full w-full overflow-y-auto px-page-x py-6">
        {slug && canUse && <CustomersList key={slug} workspaceSlug={slug} />}
      </div>
    </>
  );
});

export default WorkspaceCustomersPage;
