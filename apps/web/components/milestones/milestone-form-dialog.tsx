/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useState } from "react";
import { observer } from "mobx-react";
// plane imports
import { Button } from "@makeplane/propel/components/button";
import {
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogHeading,
  DialogMain,
  DialogTitle,
} from "@makeplane/propel/components/dialog";
import { InputField } from "@makeplane/propel/components/input-field";
import { setToast } from "@plane/blocks/toast";
import { useTranslation } from "@plane/i18n";
import type { TMilestone, TMilestonePayload } from "@plane/types";
// components
import { dateOrNull, planningErrorMessage } from "@/components/planning/helpers";
// hooks
import { useMilestone } from "@/hooks/store/use-milestone";

type Props = {
  workspaceSlug: string;
  projectId: string;
  /** The milestone to edit; left out to add one. */
  milestone?: TMilestone;
  onClose: () => void;
};

/** The form's field errors as i18n keys, or an empty object when it may be sent. */
export const validateMilestoneFields = (fields: { title: string }) => {
  const errors: Partial<Record<"title", string>> = {};
  if (!fields.title.trim()) errors.title = "planning.validation.title_required";
  return errors;
};

/** Adds a milestone to the project, or changes one: its title and target date. */
export const MilestoneFormDialog = observer(function MilestoneFormDialog(props: Props) {
  const { workspaceSlug, projectId, milestone, onClose } = props;
  const { t } = useTranslation();
  const { createMilestone, updateMilestone } = useMilestone();
  const [title, setTitle] = useState(milestone?.title ?? "");
  const [targetDate, setTargetDate] = useState(milestone?.target_date ?? "");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [isSubmitting, setIsSubmitting] = useState(false);
  const isEdit = !!milestone;

  const handleSubmit = async () => {
    const fieldErrors = Object.fromEntries(
      Object.entries(validateMilestoneFields({ title })).map(([key, value]) => [key, t(value)])
    );
    setErrors(fieldErrors);
    if (Object.keys(fieldErrors).length > 0) return;
    setIsSubmitting(true);
    const payload: TMilestonePayload = { title: title.trim(), target_date: dateOrNull(targetDate) };
    try {
      if (milestone) await updateMilestone(workspaceSlug, projectId, milestone.id, payload);
      else await createMilestone(workspaceSlug, projectId, payload);
      setToast({
        type: "success",
        title: t(isEdit ? "project_milestones.toasts.updated" : "project_milestones.toasts.created"),
      });
      onClose();
    } catch (error) {
      setToast({
        type: "error",
        title: t(isEdit ? "project_milestones.toasts.update_failed" : "project_milestones.toasts.create_failed"),
        message: planningErrorMessage(t, error),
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
              <DialogTitle>
                {milestone
                  ? t("project_milestones.form.edit_title", { name: milestone.title })
                  : t("project_milestones.form.create_title")}
              </DialogTitle>
            </DialogHeading>
          </DialogHeader>
          <DialogBody>
            <form
              id="milestone-form"
              className="flex flex-col gap-4"
              noValidate
              onSubmit={(event) => {
                event.preventDefault();
                void handleSubmit();
              }}
            >
              <InputField
                id="milestone-title"
                name="title"
                size="lg"
                orientation="vertical"
                label={t("project_milestones.fields.title")}
                required
                autoComplete="off"
                maxLength={255}
                value={title}
                disabled={isSubmitting}
                onChange={(event) => setTitle(event.target.value)}
                {...(errors.title ? { error: errors.title } : {})}
              />
              <InputField
                id="milestone-target-date"
                name="target_date"
                size="lg"
                orientation="vertical"
                type="date"
                label={t("project_milestones.fields.target_date")}
                value={targetDate}
                disabled={isSubmitting}
                onChange={(event) => setTargetDate(event.target.value)}
              />
            </form>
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
          <Button
            type="submit"
            form="milestone-form"
            variant="primary"
            size="md"
            stretch="auto"
            loading={isSubmitting}
            label={t(isEdit ? "planning.form.save" : "planning.form.create")}
          />
        </DialogActions>
      </DialogContent>
    </Dialog>
  );
});
