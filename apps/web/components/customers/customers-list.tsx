/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { observer } from "mobx-react";
import Link from "next/link";
// plane imports
import { Button } from "@makeplane/propel/components/button";
import { InputField } from "@makeplane/propel/components/input-field";
import { Pagination } from "@makeplane/propel/components/pagination";
import { SelectField } from "@makeplane/propel/components/select-field";
import { SearchOutline } from "@makeplane/propel/icons";
import { EmptyStateDetailed } from "@plane/blocks/empty-state";
import { useTranslation } from "@plane/i18n";
import type { TCustomer, TCustomerOrderBy, TCustomerProperty } from "@plane/types";
import { calculateTimeAgo, renderFormattedDate } from "@plane/utils";
// components
import type { DataTableColumn } from "@/components/common/data-table";
import { DataTable } from "@/components/common/data-table";
// hooks
import { useCustomer } from "@/hooks/store/use-customer";
import useDebounce from "@/hooks/use-debounce";
// local imports
import { CustomerFormDialog } from "./customer-form-dialog";
import { contractStatusLabel, stageLabel } from "./helpers";

export const CUSTOMERS_PER_PAGE = 25;

const SORTS: { value: TCustomerOrderBy; key: string }[] = [
  { value: "-created_at", key: "newest" },
  { value: "created_at", key: "oldest" },
  { value: "name", key: "name_asc" },
  { value: "-name", key: "name_desc" },
  { value: "-updated_at", key: "updated" },
  { value: "-customer_request_count", key: "requests" },
  { value: "-employees", key: "employees" },
];

/** Property types the list filters by, and how: an option or yes/no is picked, the rest is typed. */
const FILTERABLE = new Set(["OPTION", "BOOLEAN", "TEXT", "URL", "EMAIL", "DECIMAL", "DATETIME"]);
const NONE = "__none__";

type Props = {
  workspaceSlug: string;
};

/**
 * Workspace → Customers: every customer, a page at a time, with search (name, email, website, industry), a sort, and a
 * filter on one custom property. Members and admins add customers here; a name opens the customer. The page is only
 * rendered for members and admins (guests have no access to customers).
 */
export const CustomersList = observer(function CustomersList({ workspaceSlug }: Props) {
  const { t } = useTranslation();
  const { getListPage, getCustomer, fetchCustomers, getProperties, fetchProperties } = useCustomer();
  const [search, setSearch] = useState("");
  const debouncedSearch: string = useDebounce(search, 300);
  const [orderBy, setOrderBy] = useState<TCustomerOrderBy>("-created_at");
  const [filterPropertyId, setFilterPropertyId] = useState<string>("");
  const [filterValues, setFilterValues] = useState<string[]>([]);
  const [page, setPage] = useState(0);
  const [isLoading, setIsLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [isCreating, setIsCreating] = useState(false);

  const properties = getProperties(workspaceSlug);
  const filterable = useMemo(
    () => (properties ?? []).filter((property) => property.is_active && FILTERABLE.has(property.property_type)),
    [properties]
  );
  const filterProperty = filterable.find((property) => property.id === filterPropertyId);
  const activeFilterValues = filterValues.map((value) => value.trim()).filter(Boolean);
  const filterKey =
    filterProperty && activeFilterValues.length > 0 ? `${filterProperty.id}:${activeFilterValues.join("|")}` : "";
  const hasQuery = !!debouncedSearch.trim() || !!filterKey;

  useEffect(() => {
    fetchProperties(workspaceSlug).catch(() => undefined);
  }, [fetchProperties, workspaceSlug]);

  // A new search, sort or filter starts again at the first page.
  useEffect(() => {
    setPage(0);
  }, [debouncedSearch, orderBy, filterKey]);

  const load = useCallback(() => {
    setIsLoading(true);
    setLoadFailed(false);
    const propertyFilters = filterKey && filterProperty ? { [filterProperty.id]: activeFilterValues } : undefined;
    fetchCustomers(workspaceSlug, {
      search: debouncedSearch,
      order_by: orderBy,
      page,
      per_page: CUSTOMERS_PER_PAGE,
      ...(propertyFilters ? { property_filters: propertyFilters } : {}),
    })
      .then((result) => {
        // An answer to an older request: the newer one finishes the load.
        if (result) setIsLoading(false);
        return result;
      })
      .catch(() => {
        setLoadFailed(true);
        setIsLoading(false);
      });
    // activeFilterValues is summarised by filterKey.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [fetchCustomers, workspaceSlug, debouncedSearch, orderBy, page, filterKey]);

  useEffect(() => {
    load();
  }, [load]);

  const listPage = getListPage(workspaceSlug);
  const customers = (listPage?.ids ?? []).map((id) => getCustomer(id)).filter((c): c is TCustomer => !!c);
  const totalPages = listPage?.total_pages ?? 0;

  const columns: DataTableColumn<TCustomer>[] = [
    {
      key: "name",
      content: t("customers.columns.name"),
      tdRender: (customer) => (
        <div className="flex max-w-80 min-w-0 flex-col gap-0.5">
          <Link
            href={`/${workspaceSlug}/customers/${customer.id}`}
            className="truncate text-body-xs-medium text-primary hover:underline"
          >
            {customer.name}
          </Link>
          {(customer.email || customer.website_url) && (
            <span className="truncate text-caption-sm-regular text-tertiary">
              {customer.email || customer.website_url}
            </span>
          )}
        </div>
      ),
    },
    {
      key: "stage",
      content: t("customers.columns.stage"),
      tdRender: (customer) => <span className="text-body-xs-regular">{stageLabel(t, customer.stage) || "-"}</span>,
    },
    {
      key: "contract_status",
      content: t("customers.columns.contract_status"),
      tdRender: (customer) => (
        <span className="text-body-xs-regular">{contractStatusLabel(t, customer.contract_status) || "-"}</span>
      ),
    },
    {
      key: "domain",
      content: t("customers.columns.domain"),
      tdRender: (customer) => <span className="text-body-xs-regular">{customer.domain || "-"}</span>,
    },
    {
      key: "employees",
      content: t("customers.columns.employees"),
      tdRender: (customer) => <span className="text-body-xs-regular">{customer.employees ?? "-"}</span>,
    },
    {
      key: "requests",
      content: t("customers.columns.requests"),
      tdRender: (customer) => <span className="text-body-xs-regular">{customer.customer_request_count}</span>,
    },
    {
      key: "updated",
      content: t("customers.columns.updated"),
      tdRender: (customer) => (
        <time
          className="text-body-xs-regular text-tertiary"
          dateTime={customer.updated_at}
          title={renderFormattedDate(customer.updated_at, "MMM d, yyyy h:mma")}
        >
          {calculateTimeAgo(customer.updated_at)}
        </time>
      ),
    },
  ];

  const filterValueControl = (property: TCustomerProperty) => {
    if (property.property_type === "OPTION") {
      return (
        <SelectField<string, true>
          aria-label={t("customers.filter.value")}
          size="md"
          width="auto"
          multiple
          placeholder={t("customers.filter.value")}
          options={property.options.map((option) => ({ value: option.id, label: option.name }))}
          value={filterValues}
          onValueChange={(next) => setFilterValues(next ?? [])}
        />
      );
    }
    if (property.property_type === "BOOLEAN") {
      return (
        <SelectField<string>
          aria-label={t("customers.filter.value")}
          size="md"
          width="auto"
          options={[
            { value: NONE, label: t("customers.filter.value") },
            { value: "true", label: t("customers.value.yes") },
            { value: "false", label: t("customers.value.no") },
          ]}
          value={filterValues[0] || NONE}
          onValueChange={(value) => setFilterValues(!value || value === NONE ? [] : [value])}
        />
      );
    }
    return (
      <InputField
        id="customers-filter-value"
        name="customers-filter-value"
        aria-label={t("customers.filter.value")}
        size="md"
        orientation="vertical"
        type={property.property_type === "DATETIME" ? "date" : "text"}
        placeholder={t("customers.filter.value")}
        value={filterValues[0] ?? ""}
        onChange={(event) => setFilterValues(event.target.value ? [event.target.value] : [])}
      />
    );
  };

  const isEmptyWorkspace = !isLoading && !loadFailed && !hasQuery && listPage?.total_count === 0;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-56 grow">
          <InputField
            id="customers-search"
            name="customers-search"
            aria-label={t("customers.search_placeholder")}
            size="md"
            orientation="vertical"
            type="search"
            placeholder={t("customers.search_placeholder")}
            startIcon={<SearchOutline className="size-4" />}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </div>
        <SelectField<TCustomerOrderBy>
          aria-label={t("customers.sort.label")}
          size="md"
          width="auto"
          options={SORTS.map((sort) => ({ value: sort.value, label: t(`customers.sort.${sort.key}`) }))}
          value={orderBy}
          onValueChange={(value) => value && setOrderBy(value)}
        />
        {filterable.length > 0 && (
          <SelectField<string>
            aria-label={t("customers.filter.property")}
            size="md"
            width="auto"
            options={[
              { value: NONE, label: t("customers.filter.property") },
              ...filterable.map((property) => ({ value: property.id, label: property.display_name })),
            ]}
            value={filterPropertyId || NONE}
            onValueChange={(value) => {
              setFilterPropertyId(!value || value === NONE ? "" : value);
              setFilterValues([]);
            }}
          />
        )}
        {filterProperty && filterValueControl(filterProperty)}
        {(filterPropertyId || search) && (
          <Button
            variant="ghost"
            size="md"
            stretch="auto"
            label={t("customers.filter.clear")}
            onClick={() => {
              setSearch("");
              setFilterPropertyId("");
              setFilterValues([]);
            }}
          />
        )}
        <Button
          variant="primary"
          size="md"
          stretch="auto"
          label={t("customers.add")}
          onClick={() => setIsCreating(true)}
        />
      </div>

      {loadFailed && (
        <div role="alert" className="flex items-center gap-3 text-body-xs-regular text-danger-primary">
          {t("customers.load_failed")}
          <Button variant="secondary" size="sm" stretch="auto" label={t("customers.retry")} onClick={load} />
        </div>
      )}

      {isEmptyWorkspace ? (
        <EmptyStateDetailed
          assetKey="customer"
          title={t("customers.empty.title")}
          description={t("customers.empty.description")}
          actions={[{ label: t("customers.add"), variant: "primary", onClick: () => setIsCreating(true) }]}
        />
      ) : (
        <>
          {!loadFailed && !isLoading && customers.length === 0 && (
            <p className="rounded-lg border border-subtle bg-surface-1 px-4 py-10 text-center text-body-sm-regular text-tertiary">
              {t("customers.empty.no_match")}
            </p>
          )}
          {(customers.length > 0 || (isLoading && !listPage)) && (
            <DataTable<TCustomer>
              columns={columns}
              data={customers}
              keyExtractor={(customer) => customer.id}
              isLoading={isLoading && !listPage}
            />
          )}
          {totalPages > 1 && (
            <div className="flex items-center justify-between gap-2">
              <span className="text-caption-md-regular text-tertiary">
                {t("customers.pagination.summary", {
                  from: page * CUSTOMERS_PER_PAGE + 1,
                  to: page * CUSTOMERS_PER_PAGE + customers.length,
                  total: listPage?.total_count ?? 0,
                })}
              </span>
              <Pagination
                page={page + 1}
                pageCount={totalPages}
                onPageChange={(next) => setPage(next - 1)}
                labels={{
                  root: t("aria_labels.pagination.root"),
                  previous: t("aria_labels.pagination.previous_page"),
                  next: t("aria_labels.pagination.next_page"),
                  page: (number) => t("aria_labels.pagination.go_to_page", { page: number }),
                }}
              />
            </div>
          )}
        </>
      )}

      {isCreating && (
        <CustomerFormDialog workspaceSlug={workspaceSlug} onClose={() => setIsCreating(false)} onSaved={() => load()} />
      )}
    </div>
  );
});
