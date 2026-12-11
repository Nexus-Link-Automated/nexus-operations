/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useState } from "react";
import { observer } from "mobx-react";
// plane imports
import { Badge } from "@makeplane/propel/components/badge";
import { Button } from "@makeplane/propel/components/button";
import { Icon } from "@makeplane/propel/components/icon";
import { IconButton } from "@makeplane/propel/components/icon-button";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@makeplane/propel/components/menu";
import { Switch } from "@makeplane/propel/components/switch";
import {
  ArrowDownOutline,
  ArrowUpOutline,
  ChevronDownOutline,
  ChevronRightOutline,
  DeleteOutline,
  EditOutline,
  MoreHorizontalOutline,
  UnlinkOutline,
} from "@makeplane/propel/icons";
import { ConfirmDialog } from "@plane/blocks/dialog";
import { Loader } from "@plane/blocks/skeleton";
import { setToast } from "@plane/blocks/toast";
import { useTranslation } from "@plane/i18n";
import type { TWorkItemProperty, TWorkItemType } from "@plane/types";
// components
import { SettingsControlItem } from "@/components/settings/control-item";
// hooks
import { useWorkItemSchema } from "@/hooks/store/use-work-item-schema";
// local imports
import { propertyKind, schemaErrorMessage } from "../helpers";
import { useWorkItemSchemaAccess } from "../use-schema-access";
import { AttachPropertiesDialog, WorkItemPropertyFormDialog } from "./property-dialogs";
import { ImportWorkItemTypesDialog, WorkItemTypeFormDialog } from "./type-dialogs";

type Props = {
  workspaceSlug: string;
  projectId: string;
};

type TConfirm =
  | { kind: "remove"; type: TWorkItemType }
  | { kind: "delete"; type: TWorkItemType }
  | { kind: "detach"; type: TWorkItemType; property: TWorkItemProperty }
  | { kind: "delete_property"; type: TWorkItemType; property: TWorkItemProperty };

/**
 * Project settings → Work item types: switch types on for the project, the project's types with their custom
 * properties, and the actions each role may take (workspace admins write types and properties, project admins choose
 * the project's types; everyone else reads).
 */
export const WorkItemTypesSettings = observer(function WorkItemTypesSettings({ workspaceSlug, projectId }: Props) {
  const { t } = useTranslation();
  const schema = useWorkItemSchema();
  const { canEditCatalogue, canManageProject } = useWorkItemSchemaAccess(workspaceSlug, projectId);
  const [loadFailed, setLoadFailed] = useState(false);
  const [dialog, setDialog] = useState<
    | { kind: "type"; type?: TWorkItemType }
    | { kind: "import" }
    | { kind: "property"; type: TWorkItemType; property?: TWorkItemProperty }
    | { kind: "attach"; type: TWorkItemType }
    | null
  >(null);
  const [confirm, setConfirm] = useState<TConfirm | null>(null);
  const [isConfirming, setIsConfirming] = useState(false);
  const [isToggling, setIsToggling] = useState(false);

  useEffect(() => {
    setLoadFailed(false);
    Promise.all([
      schema.fetchProjectFeatures(workspaceSlug, projectId),
      schema.fetchProjectTypes(workspaceSlug, projectId),
      schema.fetchWorkspaceTypes(workspaceSlug),
      schema.fetchWorkspaceProperties(workspaceSlug),
    ]).catch(() => setLoadFailed(true));
  }, [workspaceSlug, projectId, schema]);

  const features = schema.projectFeatures[projectId];
  const types = schema.getProjectTypes(projectId);

  if (loadFailed)
    return <p className="text-body-xs-regular text-danger-primary">{t("work_item_schema.errors.generic")}</p>;
  if (!features || !types)
    return (
      <Loader className="flex flex-col gap-3">
        <Loader.Item height="48px" />
        <Loader.Item height="96px" />
      </Loader>
    );

  const toggleEnabled = async (enabled: boolean) => {
    setIsToggling(true);
    try {
      await schema.setTypesEnabled(workspaceSlug, projectId, enabled);
      setToast({
        type: "success",
        title: t(
          enabled ? "work_item_schema.settings.types.enabled_toast" : "work_item_schema.settings.types.disabled_toast"
        ),
      });
    } catch (error) {
      setToast({
        type: "error",
        title: t("work_item_schema.toasts.save_failed"),
        message: schemaErrorMessage(t, error),
      });
    } finally {
      setIsToggling(false);
    }
  };

  const runConfirm = async () => {
    if (!confirm) return;
    setIsConfirming(true);
    try {
      if (confirm.kind === "remove") {
        await schema.removeTypeFromProject(workspaceSlug, projectId, confirm.type.id);
        setToast({ type: "success", title: t("work_item_schema.settings.types.removed_toast") });
      } else if (confirm.kind === "delete") {
        await schema.deleteType(workspaceSlug, confirm.type.id);
        setToast({ type: "success", title: t("work_item_schema.settings.types.deleted_toast") });
      } else if (confirm.kind === "detach") {
        await schema.detachProperty(workspaceSlug, confirm.type.id, confirm.property.id);
        setToast({ type: "success", title: t("work_item_schema.settings.properties.saved_toast") });
      } else {
        await schema.deleteProperty(workspaceSlug, confirm.property.id);
        setToast({ type: "success", title: t("work_item_schema.settings.properties.deleted_toast") });
      }
      setConfirm(null);
    } catch (error) {
      setToast({
        type: "error",
        title: t("work_item_schema.toasts.delete_failed"),
        message: schemaErrorMessage(t, error),
      });
    } finally {
      setIsConfirming(false);
    }
  };

  const confirmText = (() => {
    if (!confirm) return { title: "", content: "" };
    const base = "work_item_schema.settings";
    if (confirm.kind === "remove" || confirm.kind === "delete")
      return {
        title: t(`${base}.types.${confirm.kind}_title`, { name: confirm.type.name }),
        content: t(`${base}.types.${confirm.kind}_description`),
      };
    const key = confirm.kind === "detach" ? "detach" : "delete";
    return {
      title: t(`${base}.properties.${key}_title`, { name: confirm.property.display_name }),
      content: t(`${base}.properties.${key}_description`),
    };
  })();

  return (
    <div className="flex flex-col gap-6" data-testid="work-item-types-settings">
      {!canManageProject && (
        <p className="rounded-md bg-layer-2 px-3 py-2 text-body-xs-regular text-secondary">
          {t("work_item_schema.settings.types.read_only")}
        </p>
      )}
      {canManageProject && !canEditCatalogue && (
        <p className="rounded-md bg-layer-2 px-3 py-2 text-body-xs-regular text-secondary">
          {t("work_item_schema.settings.types.catalogue_read_only")}
        </p>
      )}

      <SettingsControlItem
        title={t("work_item_schema.settings.types.enable")}
        description={t("work_item_schema.settings.types.enable_description")}
        control={
          <Switch
            size="md"
            checked={features.work_item_types}
            onCheckedChange={(checked) => void toggleEnabled(checked)}
            disabled={!canManageProject || isToggling}
            aria-label={t("work_item_schema.settings.types.enable")}
          />
        }
      />

      {(canEditCatalogue || canManageProject) && (
        <div className="flex flex-wrap gap-2">
          {canEditCatalogue && (
            <Button
              variant="primary"
              size="md"
              stretch="auto"
              label={t("work_item_schema.settings.types.create")}
              onClick={() => setDialog({ kind: "type" })}
            />
          )}
          {canManageProject && (
            <Button
              variant="secondary"
              size="md"
              stretch="auto"
              label={t("work_item_schema.settings.types.import")}
              onClick={() => setDialog({ kind: "import" })}
            />
          )}
        </div>
      )}

      {types.length === 0 ? (
        <div className="flex flex-col gap-1 rounded-md border border-subtle px-4 py-6 text-center">
          <span className="text-body-sm-medium text-primary">{t("work_item_schema.settings.types.empty_title")}</span>
          <span className="text-body-xs-regular text-tertiary">
            {t("work_item_schema.settings.types.empty_description")}
          </span>
        </div>
      ) : (
        <ul className="flex flex-col gap-3">
          {types.map((type) => (
            <WorkItemTypeRow
              key={type.id}
              workspaceSlug={workspaceSlug}
              projectId={projectId}
              type={type}
              canEditCatalogue={canEditCatalogue}
              canManageProject={canManageProject}
              onEdit={() => setDialog({ kind: "type", type })}
              onRemove={() => setConfirm({ kind: "remove", type })}
              onDelete={() => setConfirm({ kind: "delete", type })}
              onAddProperty={() => setDialog({ kind: "property", type })}
              onAttachProperty={() => setDialog({ kind: "attach", type })}
              onEditProperty={(property) => setDialog({ kind: "property", type, property })}
              onDetachProperty={(property) => setConfirm({ kind: "detach", type, property })}
              onDeleteProperty={(property) => setConfirm({ kind: "delete_property", type, property })}
            />
          ))}
        </ul>
      )}

      {dialog?.kind === "type" && (
        <WorkItemTypeFormDialog
          workspaceSlug={workspaceSlug}
          projectId={projectId}
          type={dialog.type}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === "import" && (
        <ImportWorkItemTypesDialog
          workspaceSlug={workspaceSlug}
          projectId={projectId}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === "property" && (
        <WorkItemPropertyFormDialog
          workspaceSlug={workspaceSlug}
          type={dialog.type}
          property={dialog.property}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === "attach" && (
        <AttachPropertiesDialog workspaceSlug={workspaceSlug} type={dialog.type} onClose={() => setDialog(null)} />
      )}
      <ConfirmDialog
        isOpen={!!confirm}
        handleClose={() => setConfirm(null)}
        handleSubmit={runConfirm}
        isSubmitting={isConfirming}
        title={confirmText.title}
        content={confirmText.content}
      />
    </div>
  );
});

type TRowProps = {
  workspaceSlug: string;
  projectId: string;
  type: TWorkItemType;
  canEditCatalogue: boolean;
  canManageProject: boolean;
  onEdit: () => void;
  onRemove: () => void;
  onDelete: () => void;
  onAddProperty: () => void;
  onAttachProperty: () => void;
  onEditProperty: (property: TWorkItemProperty) => void;
  onDetachProperty: (property: TWorkItemProperty) => void;
  onDeleteProperty: (property: TWorkItemProperty) => void;
};

/** One type: its name and description, its actions, and (expanded) its custom properties in order. */
const WorkItemTypeRow = observer(function WorkItemTypeRow(props: TRowProps) {
  const { workspaceSlug, projectId, type, canEditCatalogue, canManageProject } = props;
  const { t } = useTranslation();
  const { fetchTypeProperties, getTypeProperties, moveProperty, updateType } = useWorkItemSchema();
  const [isOpen, setIsOpen] = useState(false);
  const properties = getTypeProperties(type.id);

  useEffect(() => {
    if (isOpen) fetchTypeProperties(workspaceSlug, projectId, type.id).catch(() => undefined);
  }, [isOpen, workspaceSlug, projectId, type.id, fetchTypeProperties]);

  const toggleActive = async () => {
    try {
      await updateType(workspaceSlug, type.id, { is_active: !type.is_active });
    } catch (error) {
      setToast({
        type: "error",
        title: t("work_item_schema.toasts.save_failed"),
        message: schemaErrorMessage(t, error),
      });
    }
  };

  const move = async (property: TWorkItemProperty, direction: -1 | 1) => {
    try {
      await moveProperty(workspaceSlug, type.id, property.id, direction);
    } catch (error) {
      setToast({
        type: "error",
        title: t("work_item_schema.settings.properties.moved_failed"),
        message: schemaErrorMessage(t, error),
      });
    }
  };

  const hasMenu = canEditCatalogue || canManageProject;

  return (
    <li className="rounded-md border border-subtle" data-testid={`work-item-type-${type.id}`}>
      <div className="flex items-start gap-3 px-4 py-3">
        <IconButton
          variant="ghost"
          size="sm"
          icon={<Icon icon={isOpen ? ChevronDownOutline : ChevronRightOutline} />}
          aria-label={t(
            isOpen
              ? "work_item_schema.settings.types.hide_properties"
              : "work_item_schema.settings.types.show_properties"
          )}
          aria-expanded={isOpen}
          onClick={() => setIsOpen((open) => !open)}
        />
        <div className="flex min-w-0 grow flex-col gap-0.5">
          <div className="flex items-center gap-2">
            <span className="truncate text-body-sm-medium text-primary">{type.name}</span>
            {!type.is_active && (
              <Badge size="xs" variant="grey" label={t("work_item_schema.settings.types.inactive")} />
            )}
          </div>
          {type.description && <span className="text-body-xs-regular text-tertiary">{type.description}</span>}
          <span className="text-caption-sm-regular text-placeholder">
            {t("work_item_schema.settings.types.projects_count", { count: type.project_ids.length })}
          </span>
        </div>
        {hasMenu && (
          <Menu>
            <MenuTrigger
              render={
                <IconButton
                  variant="ghost"
                  size="xs"
                  aria-label={t("work_item_schema.settings.types.edit")}
                  icon={<Icon icon={MoreHorizontalOutline} />}
                />
              }
            />
            <MenuContent side="bottom" align="end">
              {canEditCatalogue && (
                <MenuItem
                  icon={<Icon icon={EditOutline} />}
                  label={t("work_item_schema.settings.types.edit")}
                  onClick={props.onEdit}
                />
              )}
              {canEditCatalogue && (
                <MenuItem
                  label={t(
                    type.is_active
                      ? "work_item_schema.settings.types.deactivate"
                      : "work_item_schema.settings.types.activate"
                  )}
                  onClick={() => void toggleActive()}
                />
              )}
              {canManageProject && (
                <MenuItem
                  icon={<Icon icon={UnlinkOutline} />}
                  label={t("work_item_schema.settings.types.remove")}
                  onClick={props.onRemove}
                />
              )}
              {canEditCatalogue && (
                <MenuItem
                  icon={<Icon icon={DeleteOutline} />}
                  label={t("work_item_schema.settings.types.delete")}
                  onClick={props.onDelete}
                />
              )}
            </MenuContent>
          </Menu>
        )}
      </div>

      {isOpen && (
        <div className="flex flex-col gap-2 border-t border-subtle px-4 py-3">
          <span className="text-body-xs-medium text-secondary">{t("work_item_schema.settings.properties.title")}</span>
          {!properties ? (
            <Loader className="flex flex-col gap-2">
              <Loader.Item height="32px" />
            </Loader>
          ) : properties.length === 0 ? (
            <p className="text-body-xs-regular text-tertiary">{t("work_item_schema.settings.properties.empty")}</p>
          ) : (
            <ul className="flex flex-col gap-1">
              {properties.map((property, index) => (
                <li
                  key={property.id}
                  className="flex items-center gap-2 rounded-md px-2 py-1.5 hover:bg-layer-transparent-hover"
                  data-testid={`work-item-property-row-${property.id}`}
                >
                  <span className="min-w-0 grow truncate text-body-xs-regular text-primary">
                    {property.display_name}
                  </span>
                  <span className="text-caption-sm-regular text-tertiary">
                    {t(`work_item_schema.settings.property_form.kinds.${kindLabel(property)}`)}
                  </span>
                  {property.is_required && (
                    <Badge size="xs" variant="warning" label={t("work_item_schema.settings.properties.required")} />
                  )}
                  {property.is_multi && (
                    <Badge size="xs" variant="info" label={t("work_item_schema.settings.properties.multi")} />
                  )}
                  {!property.is_active && (
                    <Badge size="xs" variant="grey" label={t("work_item_schema.settings.properties.inactive")} />
                  )}
                  {canEditCatalogue && (
                    <>
                      <IconButton
                        variant="ghost"
                        size="xs"
                        icon={<Icon icon={ArrowUpOutline} />}
                        aria-label={t("work_item_schema.settings.properties.move_up")}
                        disabled={index === 0}
                        onClick={() => void move(property, -1)}
                      />
                      <IconButton
                        variant="ghost"
                        size="xs"
                        icon={<Icon icon={ArrowDownOutline} />}
                        aria-label={t("work_item_schema.settings.properties.move_down")}
                        disabled={index === properties.length - 1}
                        onClick={() => void move(property, 1)}
                      />
                      <Menu>
                        <MenuTrigger
                          render={
                            <IconButton
                              variant="ghost"
                              size="xs"
                              aria-label={t("work_item_schema.settings.properties.edit")}
                              icon={<Icon icon={MoreHorizontalOutline} />}
                            />
                          }
                        />
                        <MenuContent side="bottom" align="end">
                          <MenuItem
                            icon={<Icon icon={EditOutline} />}
                            label={t("work_item_schema.settings.properties.edit")}
                            onClick={() => props.onEditProperty(property)}
                          />
                          <MenuItem
                            icon={<Icon icon={UnlinkOutline} />}
                            label={t("work_item_schema.settings.properties.detach")}
                            onClick={() => props.onDetachProperty(property)}
                          />
                          <MenuItem
                            icon={<Icon icon={DeleteOutline} />}
                            label={t("work_item_schema.settings.properties.delete")}
                            onClick={() => props.onDeleteProperty(property)}
                          />
                        </MenuContent>
                      </Menu>
                    </>
                  )}
                </li>
              ))}
            </ul>
          )}
          {canEditCatalogue && (
            <div className="flex flex-wrap gap-2 pt-1">
              <Button
                variant="secondary"
                size="sm"
                stretch="auto"
                label={t("work_item_schema.settings.properties.add")}
                onClick={props.onAddProperty}
              />
              <Button
                variant="ghost"
                size="sm"
                stretch="auto"
                label={t("work_item_schema.settings.properties.attach")}
                onClick={props.onAttachProperty}
              />
            </div>
          )}
        </div>
      )}
    </li>
  );
});

/** The kind's label key for a property row. */
const kindLabel = (property: TWorkItemProperty) => {
  const kind = propertyKind(property);
  if (kind === "paragraph") return "text";
  if (kind === "work_item") return "unsupported";
  return kind;
};
