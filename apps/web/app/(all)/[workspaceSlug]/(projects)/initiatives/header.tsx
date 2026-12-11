/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { observer } from "mobx-react";
import { useParams } from "next/navigation";
// plane imports
import { InitiativeOutline } from "@makeplane/propel/icons";
import { Breadcrumbs } from "@plane/blocks/breadcrumb";
import { Header } from "@plane/blocks/layout";
import { useTranslation } from "@plane/i18n";
// components
import { BreadcrumbLink } from "@/components/common/breadcrumb-link";
// hooks
import { useInitiative } from "@/hooks/store/use-initiative";

export const WorkspaceInitiativesHeader = observer(function WorkspaceInitiativesHeader() {
  const { t } = useTranslation();
  const { workspaceSlug, initiativeId } = useParams();
  const { getInitiative } = useInitiative();
  const current = initiativeId ? getInitiative(initiativeId.toString()) : undefined;

  return (
    <Header>
      <Header.LeftItem>
        <div className="flex items-center gap-2.5">
          <Breadcrumbs>
            <Breadcrumbs.Item
              component={
                <BreadcrumbLink
                  label={t("initiatives.title")}
                  href={initiativeId ? `/${workspaceSlug?.toString()}/initiatives` : undefined}
                  icon={<InitiativeOutline className="size-4 text-tertiary" />}
                />
              }
            />
            {current && <Breadcrumbs.Item component={<BreadcrumbLink label={current.name} isLast />} />}
          </Breadcrumbs>
        </div>
      </Header.LeftItem>
    </Header>
  );
});
