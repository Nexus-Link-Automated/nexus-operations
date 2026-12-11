/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect } from "react";
import { observer } from "mobx-react";
import Link from "next/link";
// plane imports
import { useTranslation } from "@plane/i18n";
import type { TCustomer } from "@plane/types";
import { renderFormattedDate } from "@plane/utils";
// hooks
import { useCustomer } from "@/hooks/store/use-customer";
import { useMember } from "@/hooks/store/use-member";
// local imports
import { contractStatusLabel, formatPropertyValues, isValidUrl, stageLabel } from "./helpers";

type Props = {
  workspaceSlug: string;
  customer: TCustomer;
  /** Workspace admins get a link to the property settings. */
  canManageProperties: boolean;
};

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[10rem_1fr] items-baseline gap-3 py-1.5">
      <dt className="text-body-xs-medium text-tertiary">{label}</dt>
      <dd className="min-w-0 text-body-xs-regular break-words text-primary">{children}</dd>
    </div>
  );
}

/** The customer's details, description and custom property values (every active property, set or not). */
export const CustomerOverview = observer(function CustomerOverview(props: Props) {
  const { workspaceSlug, customer, canManageProperties } = props;
  const { t } = useTranslation();
  const { getProperties, fetchProperties, valuesMap, fetchValues } = useCustomer();
  const { getUserDetails } = useMember();
  const properties = (getProperties(workspaceSlug) ?? []).filter((property) => property.is_active);
  const values = valuesMap[customer.id];
  const notSet = <span className="text-tertiary">{t("customers.value.not_set")}</span>;

  useEffect(() => {
    fetchProperties(workspaceSlug).catch(() => undefined);
    fetchValues(workspaceSlug, customer.id).catch(() => undefined);
  }, [fetchProperties, fetchValues, workspaceSlug, customer.id]);

  const website = customer.website_url;
  return (
    <div className="flex flex-col gap-6">
      <section aria-label={t("customers.detail.overview.details")}>
        <h3 className="mb-2 text-body-sm-semibold text-primary">{t("customers.detail.overview.details")}</h3>
        <dl className="flex flex-col">
          <Row label={t("customers.fields.email")}>
            {customer.email ? <a href={`mailto:${customer.email}`}>{customer.email}</a> : notSet}
          </Row>
          <Row label={t("customers.fields.website_url")}>
            {website && isValidUrl(website) ? (
              <a
                href={website.includes("://") ? website : `https://${website}`}
                target="_blank"
                rel="noopener noreferrer"
                className="hover:underline"
              >
                {website}
              </a>
            ) : (
              website || notSet
            )}
          </Row>
          <Row label={t("customers.fields.domain")}>{customer.domain || notSet}</Row>
          <Row label={t("customers.fields.employees")}>{customer.employees ?? notSet}</Row>
          <Row label={t("customers.fields.stage")}>{stageLabel(t, customer.stage) || notSet}</Row>
          <Row label={t("customers.fields.contract_status")}>
            {contractStatusLabel(t, customer.contract_status) || notSet}
          </Row>
          <Row label={t("customers.fields.revenue")}>{customer.revenue || notSet}</Row>
          <Row label={t("customers.detail.overview.added")}>{renderFormattedDate(customer.created_at) ?? "-"}</Row>
        </dl>
      </section>

      {customer.description_stripped && (
        <section aria-label={t("customers.fields.description")}>
          <h3 className="mb-2 text-body-sm-semibold text-primary">{t("customers.fields.description")}</h3>
          <p className="text-body-xs-regular whitespace-pre-line text-secondary">{customer.description_stripped}</p>
        </section>
      )}

      <section aria-label={t("customers.detail.overview.custom_properties")}>
        <div className="mb-2 flex items-center justify-between gap-2">
          <h3 className="text-body-sm-semibold text-primary">{t("customers.detail.overview.custom_properties")}</h3>
          {canManageProperties && (
            <Link
              href={`/${workspaceSlug}/settings/customer-properties`}
              className="text-caption-md-medium text-accent-primary hover:underline"
            >
              {t("customers.detail.overview.manage_properties")}
            </Link>
          )}
        </div>
        {properties.length === 0 ? (
          <p className="text-body-xs-regular text-tertiary">{t("customers.detail.overview.no_properties")}</p>
        ) : (
          <dl className="flex flex-col" data-testid="customer-property-values">
            {properties.map((property) => (
              <Row key={property.id} label={property.display_name}>
                {formatPropertyValues(t, property, values?.[property.id], (id) => getUserDetails(id)?.display_name) ||
                  notSet}
              </Row>
            ))}
          </dl>
        )}
      </section>
    </div>
  );
});
