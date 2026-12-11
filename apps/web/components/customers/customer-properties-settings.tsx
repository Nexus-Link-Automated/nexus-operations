/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useCallback, useEffect, useState } from "react";
import { observer } from "mobx-react";
// plane imports
import { Badge } from "@makeplane/propel/components/badge";
import { Button } from "@makeplane/propel/components/button";
import { ConfirmDialog } from "@plane/blocks/dialog";
import { EmptyStateCompact } from "@plane/blocks/empty-state";
import { setToast } from "@plane/blocks/toast";
import { useTranslation } from "@plane/i18n";
import type { TCustomerProperty } from "@plane/types";
// components
import type { DataTableColumn } from "@/components/common/data-table";
import { DataTable } from "@/components/common/data-table";
// hooks
import { useCustomer } from "@/hooks/store/use-customer";
// local imports
import { customerErrorMessage } from "./helpers";
import { CustomerPropertyFormDialog } from "./property-form-dialog";

type Props = {
  workspaceSlug: string;
};

type TDialog = { kind: "create" } | { kind: "edit" | "delete"; property: TCustomerProperty };

/**
 * Workspace settings → Customer properties, for workspace admins: the custom fields every customer has (text, number,
 * yes/no, date, options, member or work item relation, URL, email, file), in order. Admins add, change and delete them
 * and manage an option property's options.
 */
export const CustomerPropertiesSettings = observer(function CustomerPropertiesSettings({ workspaceSlug }: Props) {
  const { t } = useTranslation();
  const { getProperties, fetchProperties, createProperty, updateProperty, removeProperty, removePropertyOption } =
    useCustomer();
  const [loadFailed, setLoadFailed] = useState(false);
  const [dialog, setDialog] = useState<TDialog | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const properties = getProperties(workspaceSlug);

  const load = useCallback(() => {
    fetchProperties(workspaceSlug)
      .then(() => setLoadFailed(false))
      .catch(() => setLoadFailed(true));
  }, [fetchProperties, workspaceSlug]);

  useEffect(() => {
    load();
  }, [load]);

  const handleDelete = async (property: TCustomerProperty) => {
    setIsDeleting(true);
    try {
      await removeProperty(workspaceSlug, property.id);
      setToast({ type: "success", title: t("customers.properties.toasts.deleted") });
      setDialog(null);
    } catch (error) {
      setToast({
        type: "error",
        title: t("customers.properties.toasts.delete_failed"),
        message: customerErrorMessage(t, error),
      });
    } finally {
      setIsDeleting(false);
    }
  };

  const yesNo = (value: boolean) => t(value ? "customers.value.yes" : "customers.value.no");

  const columns: DataTableColumn<TCustomerProperty>[] = [
    {
      key: "name",
      content: t("customers.properties.columns.name"),
      tdRender: (property) => (
        <div className="flex max-w-80 min-w-0 flex-col gap-0.5">
          <span className="truncate text-body-xs-medium text-primary">{property.display_name}</span>
          {property.description && (
            <span className="line-clamp-2 text-caption-sm-regular text-tertiary">{property.description}</span>
          )}
        </div>
      ),
    },
    {
      key: "type",
      content: t("customers.properties.columns.type"),
      tdRender: (property) => (
        <span className="text-body-xs-regular">
          {t(`customers.properties.type.${property.property_type}`)}
          {property.property_type === "RELATION" && property.relation_type
            ? ` · ${t(`customers.properties.relation_type.${property.relation_type}`)}`
            : ""}
          {property.property_type === "OPTION"
            ? ` · ${t("customers.properties.options_count", { count: property.options.length })}`
            : ""}
        </span>
      ),
    },
    {
      key: "required",
      content: t("customers.properties.columns.required"),
      tdRender: (property) => <span className="text-body-xs-regular">{yesNo(property.is_required)}</span>,
    },
    {
      key: "multi",
      content: t("customers.properties.columns.multi"),
      tdRender: (property) => <span className="text-body-xs-regular">{yesNo(property.is_multi)}</span>,
    },
    {
      key: "status",
      content: t("customers.properties.columns.status"),
      tdRender: (property) => (
        <Badge
          size="xs"
          variant={property.is_active ? "success" : "grey"}
          label={t(property.is_active ? "customers.properties.status.active" : "customers.properties.status.inactive")}
        />
      ),
    },
    {
      key: "actions",
      content: "",
      tdRender: (property) => (
        <div className="flex flex-wrap justify-end gap-2 px-2">
          {(["edit", "delete"] as const).map((kind) => {
            const label = t(`customers.properties.actions.${kind}`);
            return (
              <Button
                key={kind}
                variant="secondary"
                size="sm"
                stretch="auto"
                label={label}
                aria-label={`${label}: ${property.display_name}`}
                onClick={() => setDialog({ kind, property })}
              />
            );
          })}
        </div>
      ),
    },
  ];

  const deleting = dialog?.kind === "delete" ? dialog.property : null;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex justify-end">
        <Button
          variant="primary"
          size="md"
          stretch="auto"
          label={t("customers.properties.add")}
          onClick={() => setDialog({ kind: "create" })}
        />
      </div>
      {loadFailed && (
        <p role="alert" className="text-body-xs-regular text-danger-primary">
          {t("customers.properties.load_failed")}
        </p>
      )}
      {properties && properties.length === 0 && (
        <EmptyStateCompact
          assetKey="custom-properties"
          title={t("customers.properties.empty")}
          align="center"
          rootClassName="rounded-lg border border-subtle bg-surface-1 py-10"
        />
      )}
      {properties && properties.length > 0 && (
        <DataTable<TCustomerProperty> columns={columns} data={properties} keyExtractor={(property) => property.id} />
      )}

      {dialog?.kind === "create" && (
        <CustomerPropertyFormDialog
          onSubmit={(data) => createProperty(workspaceSlug, data)}
          onRemoveOption={async () => undefined}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === "edit" && (
        <CustomerPropertyFormDialog
          property={dialog.property}
          onSubmit={(data) => updateProperty(workspaceSlug, dialog.property.id, data)}
          onRemoveOption={(optionId) => removePropertyOption(workspaceSlug, dialog.property.id, optionId)}
          onClose={() => setDialog(null)}
        />
      )}
      <ConfirmDialog
        isOpen={!!deleting}
        variant="danger"
        title={t("customers.properties.delete_dialog.title", { name: deleting?.display_name ?? "" })}
        content={t("customers.properties.delete_dialog.description")}
        isSubmitting={isDeleting}
        primaryButtonText={{
          default: t("customers.properties.delete_dialog.confirm"),
          loading: t("customers.properties.delete_dialog.confirming"),
        }}
        secondaryButtonText={t("common.cancel")}
        handleClose={() => setDialog(null)}
        handleSubmit={() => (deleting ? handleDelete(deleting) : Promise.resolve())}
      />
    </div>
  );
});
