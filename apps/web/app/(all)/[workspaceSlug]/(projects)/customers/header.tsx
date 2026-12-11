/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { observer } from "mobx-react";
import { useParams } from "next/navigation";
// plane imports
import { CustomersOutline } from "@makeplane/propel/icons";
import { Breadcrumbs } from "@plane/blocks/breadcrumb";
import { Header } from "@plane/blocks/layout";
import { useTranslation } from "@plane/i18n";
// components
import { BreadcrumbLink } from "@/components/common/breadcrumb-link";
// hooks
import { useCustomer } from "@/hooks/store/use-customer";

export const WorkspaceCustomersHeader = observer(function WorkspaceCustomersHeader() {
  const { t } = useTranslation();
  const { workspaceSlug, customerId } = useParams();
  const { getCustomer } = useCustomer();
  const customer = customerId ? getCustomer(customerId.toString()) : undefined;

  return (
    <Header>
      <Header.LeftItem>
        <div className="flex items-center gap-2.5">
          <Breadcrumbs>
            <Breadcrumbs.Item
              component={
                <BreadcrumbLink
                  label={t("customers.title")}
                  href={customerId ? `/${workspaceSlug?.toString()}/customers` : undefined}
                  icon={<CustomersOutline className="size-4 text-tertiary" />}
                />
              }
            />
            {customer && <Breadcrumbs.Item component={<BreadcrumbLink label={customer.name} isLast />} />}
          </Breadcrumbs>
        </div>
      </Header.LeftItem>
    </Header>
  );
});
