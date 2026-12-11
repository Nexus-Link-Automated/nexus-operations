/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useCallback, useEffect, useState } from "react";
import { observer } from "mobx-react";
import { useRouter } from "next/navigation";
// plane imports
import { Button } from "@makeplane/propel/components/button";
import { Tab, Tabs, TabsList, TabsPanel } from "@makeplane/propel/components/tabs";
import { ConfirmDialog } from "@plane/blocks/dialog";
import { EmptyStateDetailed } from "@plane/blocks/empty-state";
import { setToast } from "@plane/blocks/toast";
import { useTranslation } from "@plane/i18n";
import { CustomerServiceError } from "@plane/services";
// hooks
import { useCustomer } from "@/hooks/store/use-customer";
// components
import { CustomerPortalTab } from "@/components/portal/customer-portal-tab";
import { CustomerRequestsPortalNotice } from "@/components/portal/customer-requests-notice";
// local imports
import { CustomerFormDialog } from "./customer-form-dialog";
import { CustomerOverview } from "./customer-overview";
import { CustomerRequests } from "./customer-requests";
import { CustomerWorkItems } from "./customer-work-items";
import { contractStatusLabel, customerErrorMessage, stageLabel } from "./helpers";

export type TCustomerTab = "overview" | "requests" | "work_items" | "portal";

type Props = {
  workspaceSlug: string;
  customerId: string;
  canManageProperties: boolean;
  initialTab?: TCustomerTab;
};

/**
 * One customer: its name, stage and contract status, Edit and Delete, and four tabs: Overview (details, description,
 * custom properties), Requests, Work items, and Portal (its contacts' access to the customer portal). Rendered for workspace members and admins only. The API keeps no
 * activity history for customers, so there is no activity tab.
 */
export const CustomerDetail = observer(function CustomerDetail(props: Props) {
  const { workspaceSlug, customerId, canManageProperties, initialTab = "overview" } = props;
  const { t } = useTranslation();
  const router = useRouter();
  const { getCustomer, fetchCustomer, removeCustomer } = useCustomer();
  const [tab, setTab] = useState<TCustomerTab>(initialTab);
  const [notFound, setNotFound] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [dialog, setDialog] = useState<"edit" | "delete" | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const customer = getCustomer(customerId);

  const load = useCallback(() => {
    setLoadFailed(false);
    fetchCustomer(workspaceSlug, customerId).catch((error) => {
      if (error instanceof CustomerServiceError && error.status === 404) setNotFound(true);
      else setLoadFailed(true);
    });
  }, [fetchCustomer, workspaceSlug, customerId]);

  useEffect(() => {
    load();
  }, [load]);

  const handleDelete = async () => {
    if (!customer) return;
    setIsDeleting(true);
    try {
      await removeCustomer(workspaceSlug, customer.id);
      setToast({ type: "success", title: t("customers.toasts.deleted") });
      router.push(`/${workspaceSlug}/customers`);
    } catch (error) {
      setToast({ type: "error", title: t("customers.toasts.delete_failed"), message: customerErrorMessage(t, error) });
      setIsDeleting(false);
    }
  };

  if (notFound) {
    return (
      <EmptyStateDetailed
        assetKey="customer"
        title={t("customers.detail.not_found")}
        actions={[
          {
            label: t("customers.detail.back"),
            variant: "secondary",
            onClick: () => router.push(`/${workspaceSlug}/customers`),
          },
        ]}
      />
    );
  }
  if (!customer) {
    return loadFailed ? (
      <div role="alert" className="flex items-center gap-3 text-body-xs-regular text-danger-primary">
        {t("customers.load_failed")}
        <Button variant="secondary" size="sm" stretch="auto" label={t("customers.retry")} onClick={load} />
      </div>
    ) : null;
  }

  const badges = [stageLabel(t, customer.stage), contractStatusLabel(t, customer.contract_status)].filter(Boolean);

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <span
            aria-hidden
            className="flex size-10 shrink-0 items-center justify-center rounded-md bg-layer-2 text-body-md-semibold text-secondary"
          >
            {customer.name.charAt(0).toUpperCase()}
          </span>
          <div className="flex min-w-0 flex-col gap-0.5">
            <h2 className="truncate text-h5-semibold text-primary">{customer.name}</h2>
            {badges.length > 0 && <span className="text-caption-md-regular text-tertiary">{badges.join(" · ")}</span>}
          </div>
        </div>
        <div className="flex gap-2">
          <Button
            variant="secondary"
            size="md"
            stretch="auto"
            label={t("customers.detail.edit")}
            onClick={() => setDialog("edit")}
          />
          <Button
            variant="secondary"
            size="md"
            stretch="auto"
            label={t("customers.detail.delete")}
            onClick={() => setDialog("delete")}
          />
        </div>
      </div>

      <Tabs variant="underline" value={tab} onValueChange={(value) => setTab(value as TCustomerTab)}>
        <TabsList>
          <Tab value="overview" label={t("customers.detail.tabs.overview")} />
          <Tab value="requests" label={`${t("customers.detail.tabs.requests")} (${customer.customer_request_count})`} />
          <Tab value="work_items" label={t("customers.detail.tabs.work_items")} />
          <Tab value="portal" label={t("portal.customer.tab")} />
        </TabsList>
        <TabsPanel value="overview">
          <div className="pt-4">
            <CustomerOverview
              workspaceSlug={workspaceSlug}
              customer={customer}
              canManageProperties={canManageProperties}
            />
          </div>
        </TabsPanel>
        <TabsPanel value="requests">
          <div className="pt-4">
            {tab === "requests" && (
              <CustomerRequestsPortalNotice workspaceSlug={workspaceSlug} customerId={customer.id} />
            )}
            <CustomerRequests workspaceSlug={workspaceSlug} customerId={customer.id} showSla={canManageProperties} />
          </div>
        </TabsPanel>
        <TabsPanel value="work_items">
          <div className="pt-4">
            <CustomerWorkItems workspaceSlug={workspaceSlug} customerId={customer.id} />
          </div>
        </TabsPanel>
        <TabsPanel value="portal">
          <div className="pt-4">
            {tab === "portal" && (
              <CustomerPortalTab
                workspaceSlug={workspaceSlug}
                customerId={customer.id}
                isWorkspaceAdmin={canManageProperties}
              />
            )}
          </div>
        </TabsPanel>
      </Tabs>

      {dialog === "edit" && (
        <CustomerFormDialog workspaceSlug={workspaceSlug} customer={customer} onClose={() => setDialog(null)} />
      )}
      <ConfirmDialog
        isOpen={dialog === "delete"}
        variant="danger"
        title={t("customers.delete_dialog.title", { name: customer.name })}
        content={t("customers.delete_dialog.description")}
        isSubmitting={isDeleting}
        primaryButtonText={{
          default: t("customers.delete_dialog.confirm"),
          loading: t("customers.delete_dialog.confirming"),
        }}
        secondaryButtonText={t("common.cancel")}
        handleClose={() => setDialog(null)}
        handleSubmit={handleDelete}
      />
    </div>
  );
});
