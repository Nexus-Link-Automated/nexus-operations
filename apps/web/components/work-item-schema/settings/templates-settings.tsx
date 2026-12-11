/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useState } from "react";
import { observer } from "mobx-react";
// plane imports
import { Button } from "@makeplane/propel/components/button";
import { Icon } from "@makeplane/propel/components/icon";
import { IconButton } from "@makeplane/propel/components/icon-button";
import { DeleteOutline, EditOutline } from "@makeplane/propel/icons";
import { ConfirmDialog } from "@plane/blocks/dialog";
import { Loader } from "@plane/blocks/skeleton";
import { setToast } from "@plane/blocks/toast";
import { useTranslation } from "@plane/i18n";
import type { TWorkItemTemplate } from "@plane/types";
// hooks
import { useWorkItemSchema } from "@/hooks/store/use-work-item-schema";
// local imports
import { schemaErrorMessage } from "../helpers";
import { useWorkItemSchemaAccess } from "../use-schema-access";
import { WorkItemTemplateFormDialog } from "./template-dialog";

type Props = {
  workspaceSlug: string;
  projectId: string;
};

/**
 * Project settings → Work item templates: this project's templates (project admins edit them) and the workspace's
 * (workspace admins edit them), both offered by "Create from template" in the create dialog.
 */
export const WorkItemTemplatesSettings = observer(function WorkItemTemplatesSettings({
  workspaceSlug,
  projectId,
}: Props) {
  const { t } = useTranslation();
  const schema = useWorkItemSchema();
  const { canEditCatalogue, canManageProject } = useWorkItemSchemaAccess(workspaceSlug, projectId);
  const [loadFailed, setLoadFailed] = useState(false);
  const [editing, setEditing] = useState<TWorkItemTemplate | "new" | null>(null);
  const [deleting, setDeleting] = useState<TWorkItemTemplate | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  useEffect(() => {
    setLoadFailed(false);
    Promise.all([
      schema.fetchTemplates(workspaceSlug),
      schema.fetchProjectFeatures(workspaceSlug, projectId),
      schema.fetchProjectTypes(workspaceSlug, projectId),
    ]).catch(() => setLoadFailed(true));
  }, [workspaceSlug, projectId, schema]);

  const all = schema.workspaceTemplates[workspaceSlug];
  if (loadFailed)
    return <p className="text-body-xs-regular text-danger-primary">{t("work_item_schema.errors.generic")}</p>;
  if (!all)
    return (
      <Loader className="flex flex-col gap-3">
        <Loader.Item height="48px" />
      </Loader>
    );

  const projectTemplates = all.filter((template) => template.project === projectId);
  const workspaceTemplates = all.filter((template) => template.project === null);
  const canEdit = (template: TWorkItemTemplate) => (template.project ? canManageProject : canEditCatalogue);

  const remove = async () => {
    if (!deleting) return;
    setIsDeleting(true);
    try {
      await schema.deleteTemplate(workspaceSlug, deleting.project, deleting.id);
      setToast({ type: "success", title: t("work_item_schema.settings.templates.deleted_toast") });
      setDeleting(null);
    } catch (error) {
      setToast({
        type: "error",
        title: t("work_item_schema.toasts.delete_failed"),
        message: schemaErrorMessage(t, error),
      });
    } finally {
      setIsDeleting(false);
    }
  };

  const section = (key: string, templates: TWorkItemTemplate[]) => (
    <section className="flex flex-col gap-2" aria-label={t(`work_item_schema.settings.templates.${key}`)}>
      <h4 className="text-body-sm-medium text-primary">{t(`work_item_schema.settings.templates.${key}`)}</h4>
      {templates.length === 0 ? (
        <p className="text-body-xs-regular text-tertiary">{t("work_item_schema.settings.templates.empty")}</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {templates.map((template) => (
            <li
              key={template.id}
              className="flex items-center gap-3 rounded-md border border-subtle px-4 py-3"
              data-testid={`work-item-template-${template.id}`}
            >
              <div className="flex min-w-0 grow flex-col gap-0.5">
                <span className="truncate text-body-sm-medium text-primary">{template.name}</span>
                {(template.short_description || template.template_data?.name) && (
                  <span className="truncate text-body-xs-regular text-tertiary">
                    {template.short_description || template.template_data?.name}
                  </span>
                )}
              </div>
              {canEdit(template) && (
                <>
                  <IconButton
                    variant="ghost"
                    size="sm"
                    icon={<Icon icon={EditOutline} />}
                    aria-label={t("work_item_schema.settings.templates.edit")}
                    onClick={() => setEditing(template)}
                  />
                  <IconButton
                    variant="ghost"
                    size="sm"
                    icon={<Icon icon={DeleteOutline} />}
                    aria-label={t("work_item_schema.settings.templates.delete")}
                    onClick={() => setDeleting(template)}
                  />
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );

  return (
    <div className="flex flex-col gap-6" data-testid="work-item-templates-settings">
      {!canManageProject && (
        <p className="rounded-md bg-layer-2 px-3 py-2 text-body-xs-regular text-secondary">
          {t("work_item_schema.settings.templates.read_only")}
        </p>
      )}
      {(canManageProject || canEditCatalogue) && (
        <div>
          <Button
            variant="primary"
            size="md"
            stretch="auto"
            label={t("work_item_schema.settings.templates.create")}
            onClick={() => setEditing("new")}
          />
        </div>
      )}
      {section("project_section", projectTemplates)}
      {section("workspace_section", workspaceTemplates)}
      {!canEditCatalogue && workspaceTemplates.length > 0 && (
        <p className="text-caption-md-regular text-tertiary">
          {t("work_item_schema.settings.templates.workspace_read_only")}
        </p>
      )}

      {editing && (
        <WorkItemTemplateFormDialog
          workspaceSlug={workspaceSlug}
          projectId={projectId}
          template={editing === "new" ? undefined : editing}
          canCreateProjectTemplate={canManageProject}
          canCreateWorkspaceTemplate={canEditCatalogue}
          onClose={() => setEditing(null)}
        />
      )}
      <ConfirmDialog
        isOpen={!!deleting}
        handleClose={() => setDeleting(null)}
        handleSubmit={remove}
        isSubmitting={isDeleting}
        title={t("work_item_schema.settings.templates.delete_title", { name: deleting?.name ?? "" })}
        content={t("work_item_schema.settings.templates.delete_description")}
      />
    </div>
  );
});
