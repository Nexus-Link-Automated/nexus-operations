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
import { SelectField } from "@makeplane/propel/components/select-field";
import { TextAreaField } from "@makeplane/propel/components/text-area-field";
import { setToast } from "@plane/blocks/toast";
import { useTranslation } from "@plane/i18n";
import type { TInitiative, TInitiativePayload, TInitiativeState } from "@plane/types";
import { INITIATIVE_STATES } from "@plane/types";
// hooks
import { useInitiative } from "@/hooks/store/use-initiative";
// local imports
import { dateOrNull, isBefore, planningErrorMessage, textToHtml } from "@/components/planning/helpers";
import { PlanningLeadSelect } from "@/components/planning/lead-select";

/** The API's limit on names. */
export const MAX_NAME_LENGTH = 255;

type Props = {
  workspaceSlug: string;
  /** The initiative to edit; left out to add one. */
  initiative?: TInitiative;
  onClose: () => void;
  onSaved?: (initiative: TInitiative) => void;
};

type TFields = {
  name: string;
  state: TInitiativeState;
  lead: string | null;
  start_date: string;
  end_date: string;
  description: string;
};

const fieldsOf = (initiative?: TInitiative): TFields => ({
  name: initiative?.name ?? "",
  state: initiative?.state ?? "DRAFT",
  lead: initiative?.lead ?? null,
  start_date: initiative?.start_date ?? "",
  end_date: initiative?.end_date ?? "",
  description: "",
});

/** The form's field errors as i18n keys, or an empty object when it may be sent. */
export const validateInitiativeFields = (fields: Pick<TFields, "name" | "start_date" | "end_date">) => {
  const errors: Partial<Record<"name" | "end_date", string>> = {};
  if (!fields.name.trim()) errors.name = "planning.validation.name_required";
  if (isBefore(fields.end_date, fields.start_date)) errors.end_date = "planning.validation.end_before_start";
  return errors;
};

/** What a save sends: every field on create, only the changed ones on edit. */
const payloadOf = (fields: TFields, initiative?: TInitiative): TInitiativePayload => {
  const next: TInitiativePayload = {
    name: fields.name.trim(),
    state: fields.state,
    lead: fields.lead,
    start_date: dateOrNull(fields.start_date),
    end_date: dateOrNull(fields.end_date),
  };
  if (!initiative) {
    if (fields.description.trim()) next.description_html = textToHtml(fields.description);
    return next;
  }
  const changes: TInitiativePayload = {};
  for (const [key, value] of Object.entries(next) as [keyof TInitiativePayload, unknown][]) {
    if ((initiative[key as keyof TInitiative] ?? null) !== value) (changes as Record<string, unknown>)[key] = value;
  }
  return changes;
};

/**
 * Adds an initiative or changes one: name, state, lead and dates (and, when adding, a plain-text description; the
 * detail page edits the description in full).
 */
export const InitiativeFormDialog = observer(function InitiativeFormDialog(props: Props) {
  const { workspaceSlug, initiative, onClose, onSaved } = props;
  const { t } = useTranslation();
  const { createInitiative, updateInitiative } = useInitiative();
  const [fields, setFields] = useState<TFields>(() => fieldsOf(initiative));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [isSubmitting, setIsSubmitting] = useState(false);
  const isEdit = !!initiative;

  const setField = <K extends keyof TFields>(key: K, value: TFields[K]) =>
    setFields((current) => ({ ...current, [key]: value }));

  const handleSubmit = async () => {
    const fieldErrors = Object.fromEntries(
      Object.entries(validateInitiativeFields(fields)).map(([key, value]) => [key, t(value)])
    );
    setErrors(fieldErrors);
    if (Object.keys(fieldErrors).length > 0) return;
    setIsSubmitting(true);
    try {
      const payload = payloadOf(fields, initiative);
      let saved = initiative;
      if (!initiative) saved = await createInitiative(workspaceSlug, payload);
      else if (Object.keys(payload).length > 0) saved = await updateInitiative(workspaceSlug, initiative.id, payload);
      setToast({ type: "success", title: t(isEdit ? "initiatives.toasts.updated" : "initiatives.toasts.created") });
      if (saved) onSaved?.(saved);
      onClose();
    } catch (error) {
      setToast({
        type: "error",
        title: t(isEdit ? "initiatives.toasts.update_failed" : "initiatives.toasts.create_failed"),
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
      <DialogContent size="lg">
        <DialogMain>
          <DialogHeader>
            <DialogHeading>
              <DialogTitle>
                {initiative
                  ? t("initiatives.form.edit_title", { name: initiative.name })
                  : t("initiatives.form.create_title")}
              </DialogTitle>
            </DialogHeading>
          </DialogHeader>
          <DialogBody>
            <form
              id="initiative-form"
              className="flex flex-col gap-4"
              noValidate
              onSubmit={(event) => {
                event.preventDefault();
                void handleSubmit();
              }}
            >
              <InputField
                id="initiative-name"
                name="name"
                size="lg"
                orientation="vertical"
                label={t("planning.fields.name")}
                required
                autoComplete="off"
                maxLength={MAX_NAME_LENGTH}
                value={fields.name}
                disabled={isSubmitting}
                onChange={(event) => setField("name", event.target.value)}
                {...(errors.name ? { error: errors.name } : {})}
              />
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <SelectField<TInitiativeState>
                  label={t("initiatives.fields.state")}
                  size="lg"
                  width="auto"
                  options={INITIATIVE_STATES.map((state) => ({ value: state, label: t(`initiatives.state.${state}`) }))}
                  value={fields.state}
                  disabled={isSubmitting}
                  onValueChange={(value) => value && setField("state", value)}
                />
                <PlanningLeadSelect
                  workspaceSlug={workspaceSlug}
                  value={fields.lead}
                  disabled={isSubmitting}
                  onChange={(lead) => setField("lead", lead)}
                />
                <InputField
                  id="initiative-start-date"
                  name="start_date"
                  size="lg"
                  orientation="vertical"
                  type="date"
                  label={t("planning.fields.start_date")}
                  value={fields.start_date}
                  disabled={isSubmitting}
                  onChange={(event) => setField("start_date", event.target.value)}
                />
                <InputField
                  id="initiative-end-date"
                  name="end_date"
                  size="lg"
                  orientation="vertical"
                  type="date"
                  label={t("planning.fields.end_date")}
                  value={fields.end_date}
                  disabled={isSubmitting}
                  onChange={(event) => setField("end_date", event.target.value)}
                  {...(errors.end_date ? { error: errors.end_date } : {})}
                />
              </div>
              {!isEdit && (
                <TextAreaField
                  id="initiative-description"
                  name="description"
                  size="lg"
                  resize="none"
                  autoResize
                  maxRows={8}
                  label={t("planning.fields.description")}
                  value={fields.description}
                  disabled={isSubmitting}
                  onChange={(event) => setField("description", event.target.value)}
                />
              )}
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
            form="initiative-form"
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
