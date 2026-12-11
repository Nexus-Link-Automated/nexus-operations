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
import { CustomerDetail } from "@/components/customers/customer-detail";
import { useCustomerAccess } from "@/components/customers/helpers";
// hooks
import { useCustomer } from "@/hooks/store/use-customer";

const WorkspaceCustomerPage = observer(function WorkspaceCustomerPage() {
  const { workspaceSlug, customerId } = useParams();
  const { t } = useTranslation();
  const slug = workspaceSlug?.toString();
  const id = customerId?.toString();
  const { isLoaded, canUse, canManageProperties } = useCustomerAccess(slug);
  const { getCustomer } = useCustomer();

  if (isLoaded && !canUse) return <NotAuthorizedView className="h-auto" />;

  return (
    <>
      <PageHead title={getCustomer(id)?.name ?? t("customers.title")} />
      <div className="relative h-full w-full overflow-y-auto px-page-x py-6">
        {slug && id && canUse && (
          <CustomerDetail key={id} workspaceSlug={slug} customerId={id} canManageProperties={canManageProperties} />
        )}
      </div>
    </>
  );
});

export default WorkspaceCustomerPage;
