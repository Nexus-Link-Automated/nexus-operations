/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useMemo, useState } from "react";
import { observer } from "mobx-react";
// plane imports
import { Button } from "@makeplane/propel/components/button";
import {
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogHeading,
  DialogMain,
  DialogTitle,
} from "@makeplane/propel/components/dialog";
import { InputField } from "@makeplane/propel/components/input-field";
import { SelectField } from "@makeplane/propel/components/select-field";
import { EUserPermissions } from "@plane/constants";
import { setToast } from "@plane/blocks/toast";
import { useTranslation } from "@plane/i18n";
import type { TCustomerRequest, TCustomerRequestConversion, TCustomerRequestConverted } from "@plane/types";
// hooks
import { useProject } from "@/hooks/store/use-project";
import { useUserPermissions } from "@/hooks/store/user";
// local imports
import { customerErrorMessage } from "./helpers";

type Props = {
  workspaceSlug: string;
  request: TCustomerRequest;
  /** Creates the work item; a refusal is thrown. */
  onSubmit: (data: TCustomerRequestConversion) => Promise<TCustomerRequestConverted>;
  onClose: () => void;
};

/**
 * Turns a customer request into a work item in a project the user can add work items to (a project member or admin,
 * as the API requires), with the request's name unless changed. The new work item is linked to the customer through
 * the request.
 */
export const ConvertRequestDialog = observer(function ConvertRequestDialog(props: Props) {
  const { workspaceSlug, request, onSubmit, onClose } = props;
  const { t } = useTranslation();
  const { joinedProjectIds, getPartialProjectById } = useProject();
  const { workspaceProjectsPermissions } = useUserPermissions();
  const projects = useMemo(
    () =>
      joinedProjectIds
        .filter(
          (projectId) =>
            Number(workspaceProjectsPermissions?.[workspaceSlug]?.[projectId] ?? 0) >= EUserPermissions.MEMBER
        )
        .map((projectId) => getPartialProjectById(projectId))
        .filter((project) => !!project && !project.archived_at),
    [joinedProjectIds, workspaceProjectsPermissions, workspaceSlug, getPartialProjectById]
  );
  const [projectId, setProjectId] = useState<string | null>(projects.length === 1 ? (projects[0]?.id ?? null) : null);
  const [name, setName] = useState(request.name);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleSubmit = async () => {
    const next: Record<string, string> = {};
    if (!projectId) next.project = t("customers.requests.convert_dialog.project_required");
    if (!name.trim()) next.name = t("customers.requests.form.name_required");
    setErrors(next);
    if (!projectId || Object.keys(next).length > 0) return;
    setIsSubmitting(true);
    try {
      const converted = await onSubmit({
        project_id: projectId,
        ...(name.trim() !== request.name ? { name: name.trim() } : {}),
      });
      setToast({
        type: "success",
        title: t("customers.requests.toasts.converted", {
          id: `${converted.work_item.project__identifier}-${converted.work_item.sequence_id}`,
        }),
      });
      onClose();
    } catch (error) {
      setToast({
        type: "error",
        title: t("customers.requests.toasts.convert_failed"),
        message: customerErrorMessage(t, error),
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !isSubmitting) onClose();
      }}
    >
      <DialogContent size="md">
        <DialogMain>
          <DialogHeader>
            <DialogHeading>
              <DialogTitle>{t("customers.requests.convert_dialog.title", { name: request.name })}</DialogTitle>
              <DialogDescription>{t("customers.requests.convert_dialog.description")}</DialogDescription>
            </DialogHeading>
          </DialogHeader>
          <DialogBody>
            {projects.length === 0 ? (
              <p className="text-body-xs-regular text-tertiary">{t("customers.requests.convert_dialog.no_projects")}</p>
            ) : (
              <form
                id="convert-request-form"
                className="flex flex-col gap-4"
                noValidate
                onSubmit={(event) => {
                  event.preventDefault();
                  void handleSubmit();
                }}
              >
                <SelectField<string>
                  label={t("customers.requests.convert_dialog.project")}
                  required
                  size="lg"
                  width="auto"
                  placeholder={t("customers.requests.convert_dialog.project_placeholder")}
                  options={projects.map((project) => ({
                    value: project!.id,
                    label: `${project!.name} (${project!.identifier})`,
                  }))}
                  value={projectId}
                  disabled={isSubmitting}
                  onValueChange={(value) => setProjectId(value ?? null)}
                  {...(errors.project ? { error: errors.project } : {})}
                />
                <InputField
                  id="convert-request-name"
                  name="name"
                  size="lg"
                  orientation="vertical"
                  label={t("customers.requests.convert_dialog.name")}
                  required
                  autoComplete="off"
                  maxLength={255}
                  value={name}
                  disabled={isSubmitting}
                  onChange={(event) => setName(event.target.value)}
                  {...(errors.name ? { error: errors.name } : {})}
                />
              </form>
            )}
          </DialogBody>
        </DialogMain>
        <DialogActions>
          <Button
            variant="secondary"
            size="md"
            stretch="auto"
            label={t("common.cancel")}
            disabled={isSubmitting}
            onClick={onClose}
          />
          {projects.length > 0 && (
            <Button
              type="submit"
              form="convert-request-form"
              variant="primary"
              size="md"
              stretch="auto"
              loading={isSubmitting}
              label={t(
                isSubmitting ? "customers.requests.convert_dialog.creating" : "customers.requests.convert_dialog.create"
              )}
            />
          )}
        </DialogActions>
      </DialogContent>
    </Dialog>
  );
});
