/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useCallback, useEffect, useState } from "react";
import { observer } from "mobx-react";
import Link from "next/link";
// plane imports
import { Button } from "@makeplane/propel/components/button";
import { Icon } from "@makeplane/propel/components/icon";
import { IconButton } from "@makeplane/propel/components/icon-button";
import { InputField } from "@makeplane/propel/components/input-field";
import { CloseOutline, SearchOutline } from "@makeplane/propel/icons";
import { setToast } from "@plane/blocks/toast";
import { useTranslation } from "@plane/i18n";
import type { TCustomer } from "@plane/types";
// hooks
import { useCustomer } from "@/hooks/store/use-customer";
import { useIssueDetail } from "@/hooks/store/use-issue-detail";
import useDebounce from "@/hooks/use-debounce";
// local imports
import { customerErrorMessage, useCustomerAccess } from "./helpers";

type Props = {
  workspaceSlug: string;
  issueId: string;
};

/**
 * The work item's customers, in the detail and peek sidebars: each opens the customer; members and admins link a
 * customer (searched by name, email, website or industry) and unlink one, which removes every link between the two,
 * including the ones made through the customer's requests. Hidden from guests, who have no access to customers. An
 * archived work item shows its customers without the actions, since the API links only live work items.
 */
export const WorkItemCustomersPanel = observer(function WorkItemCustomersPanel({ workspaceSlug, issueId }: Props) {
  const { t } = useTranslation();
  const { canUse } = useCustomerAccess(workspaceSlug);
  const {
    workItemCustomersMap,
    fetchWorkItemCustomers,
    searchCustomers,
    linkCustomerToWorkItem,
    unlinkCustomerFromWorkItem,
  } = useCustomer();
  const {
    issue: { getIssueById },
  } = useIssueDetail();
  const [loadFailed, setLoadFailed] = useState(false);
  const [isPicking, setIsPicking] = useState(false);
  const [search, setSearch] = useState("");
  const debouncedSearch: string = useDebounce(search, 300);
  const [results, setResults] = useState<TCustomer[] | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const customers = workItemCustomersMap[issueId];
  const readOnly = !!getIssueById(issueId)?.archived_at;

  const load = useCallback(() => {
    setLoadFailed(false);
    fetchWorkItemCustomers(workspaceSlug, issueId).catch(() => setLoadFailed(true));
  }, [fetchWorkItemCustomers, workspaceSlug, issueId]);

  useEffect(() => {
    if (canUse && workspaceSlug && issueId) load();
  }, [canUse, load, workspaceSlug, issueId]);

  useEffect(() => {
    if (!isPicking) return;
    let stale = false;
    searchCustomers(workspaceSlug, debouncedSearch)
      .then((found) => {
        if (!stale) setResults(found);
        return found;
      })
      .catch(() => {
        if (!stale) setResults([]);
      });
    return () => {
      stale = true;
    };
  }, [isPicking, debouncedSearch, searchCustomers, workspaceSlug]);

  if (!canUse) return null;

  const closePicker = () => {
    setIsPicking(false);
    setSearch("");
    setResults(null);
  };

  const link = async (customer: TCustomer) => {
    setBusyId(customer.id);
    try {
      await linkCustomerToWorkItem(workspaceSlug, issueId, customer.id);
      setToast({ type: "success", title: t("customers.panel.linked", { name: customer.name }) });
      closePicker();
    } catch (error) {
      setToast({ type: "error", title: t("customers.panel.link_failed"), message: customerErrorMessage(t, error) });
    } finally {
      setBusyId(null);
    }
  };

  const unlink = async (customer: TCustomer) => {
    setBusyId(customer.id);
    try {
      await unlinkCustomerFromWorkItem(workspaceSlug, issueId, customer.id);
      setToast({ type: "success", title: t("customers.panel.unlinked", { name: customer.name }) });
    } catch (error) {
      setToast({ type: "error", title: t("customers.panel.unlink_failed"), message: customerErrorMessage(t, error) });
    } finally {
      setBusyId(null);
    }
  };

  const linkedIds = new Set((customers ?? []).map((customer) => customer.id));
  const choices = (results ?? []).filter((customer) => !linkedIds.has(customer.id));

  return (
    <section className="flex flex-col gap-3" aria-label={t("customers.panel.title")}>
      <div className="flex items-center justify-between gap-2">
        <h5 className="text-body-sm-semibold text-primary">{t("customers.panel.title")}</h5>
        {!readOnly && !isPicking && (
          <Button
            variant="ghost"
            size="sm"
            stretch="auto"
            label={t("customers.panel.add")}
            onClick={() => setIsPicking(true)}
          />
        )}
      </div>
      {loadFailed && <p className="text-caption-md-regular text-danger-primary">{t("customers.panel.load_failed")}</p>}
      {customers && customers.length === 0 && !isPicking && (
        <p className="text-caption-md-regular text-tertiary">{t("customers.panel.empty")}</p>
      )}
      {customers && customers.length > 0 && (
        <ul className="flex flex-col gap-1">
          {customers.map((customer) => (
            <li
              key={customer.id}
              data-testid="work-item-customer"
              className="flex items-center justify-between gap-2 rounded-md px-1 py-0.5 hover:bg-layer-1"
            >
              <Link
                href={`/${workspaceSlug}/customers/${customer.id}`}
                className="truncate text-body-xs-medium text-primary hover:underline"
              >
                {customer.name}
              </Link>
              {!readOnly && (
                <IconButton
                  variant="ghost"
                  size="sm"
                  icon={<Icon icon={CloseOutline} />}
                  aria-label={t("customers.panel.unlink_aria", { name: customer.name })}
                  disabled={busyId === customer.id}
                  onClick={() => void unlink(customer)}
                />
              )}
            </li>
          ))}
        </ul>
      )}
      {isPicking && (
        <div className="flex flex-col gap-2 rounded-md border border-subtle p-2">
          <InputField
            id={`work-item-customer-search-${issueId}`}
            name="customer-search"
            aria-label={t("customers.panel.search_placeholder")}
            size="md"
            orientation="vertical"
            type="search"
            placeholder={t("customers.panel.search_placeholder")}
            startIcon={<SearchOutline className="size-3.5" />}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          {results !== null && choices.length === 0 && (
            <p className="px-1 text-caption-md-regular text-tertiary">{t("customers.panel.no_results")}</p>
          )}
          {choices.length > 0 && (
            <ul className="flex max-h-48 flex-col gap-0.5 overflow-y-auto" aria-label={t("customers.panel.results")}>
              {choices.map((customer) => (
                <li key={customer.id}>
                  <button
                    type="button"
                    className="w-full truncate rounded-sm px-2 py-1 text-left text-body-xs-regular text-primary hover:bg-layer-1 disabled:opacity-60"
                    disabled={busyId !== null}
                    onClick={() => void link(customer)}
                  >
                    {customer.name}
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div>
            <Button variant="ghost" size="sm" stretch="auto" label={t("common.cancel")} onClick={closePicker} />
          </div>
        </div>
      )}
    </section>
  );
});
