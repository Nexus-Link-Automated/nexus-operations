/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useState } from "react";
import { observer } from "mobx-react";
// plane imports
import { Button } from "@makeplane/propel/components/button";
import { CheckboxField } from "@makeplane/propel/components/checkbox-field";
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
import type { TRelease, TReleasePayload, TReleaseStatus } from "@plane/types";
import { RELEASE_STATUSES } from "@plane/types";
// components
import { dateOrNull, planningErrorMessage, textToHtml } from "@/components/planning/helpers";
import { PlanningLeadSelect } from "@/components/planning/lead-select";
// hooks
import { useRelease } from "@/hooks/store/use-release";

const NONE = "__none__";

type Props = {
  workspaceSlug: string;
  /** The release to edit; left out to add one. */
  release?: TRelease;
  onClose: () => void;
  onSaved?: (release: TRelease) => void;
};

type TFields = {
  name: string;
  status: TReleaseStatus;
  release_date: string;
  lead: string | null;
  tag: string | null;
  is_prerelease: boolean;
  label_ids: string[];
  description: string;
};

const fieldsOf = (release?: TRelease): TFields => ({
  name: release?.name ?? "",
  status: release?.status ?? "unreleased",
  release_date: release?.release_date ?? "",
  lead: release?.lead ?? null,
  tag: release?.tag ?? null,
  is_prerelease: release?.is_prerelease ?? false,
  label_ids: release?.label_ids ?? [],
  description: "",
});

/** The form's field errors as i18n keys, or an empty object when it may be sent. */
export const validateReleaseFields = (fields: Pick<TFields, "name">) => {
  const errors: Partial<Record<"name", string>> = {};
  if (!fields.name.trim()) errors.name = "planning.validation.name_required";
  return errors;
};

/** What a save sends: every field on create, only the changed ones on edit (labels go through their own route). */
const payloadOf = (fields: TFields, release?: TRelease): TReleasePayload => {
  const next: TReleasePayload = {
    name: fields.name.trim(),
    status: fields.status,
    release_date: dateOrNull(fields.release_date),
    lead: fields.lead,
    tag: fields.tag,
    is_prerelease: fields.is_prerelease,
  };
  if (!release) {
    if (fields.description.trim()) next.description_html = textToHtml(fields.description);
    return next;
  }
  const changes: TReleasePayload = {};
  for (const [key, value] of Object.entries(next) as [keyof TReleasePayload, unknown][]) {
    if ((release[key as keyof TRelease] ?? null) !== value) (changes as Record<string, unknown>)[key] = value;
  }
  return changes;
};

/**
 * Adds a release or changes one: name, status, release date, version tag, lead, pre-release, labels (and, when
 * adding, a plain-text description). Labels and tags come from the workspace palette ("Labels and tags").
 */
export const ReleaseFormDialog = observer(function ReleaseFormDialog(props: Props) {
  const { workspaceSlug, release, onClose, onSaved } = props;
  const { t } = useTranslation();
  const { createRelease, updateRelease, setReleaseLabels, labelsMap, tagsMap, fetchLabels, fetchTags } = useRelease();
  const [fields, setFields] = useState<TFields>(() => fieldsOf(release));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [isSubmitting, setIsSubmitting] = useState(false);
  // The release as saved by this dialog, so a retry after a refused label change edits it rather than adding again.
  const [saved, setSaved] = useState<TRelease | undefined>(release);
  const isEdit = !!release;
  const labels = labelsMap[workspaceSlug];
  const tags = tagsMap[workspaceSlug];

  useEffect(() => {
    if (!labels) fetchLabels(workspaceSlug).catch(() => undefined);
    if (!tags) fetchTags(workspaceSlug).catch(() => undefined);
  }, [labels, tags, fetchLabels, fetchTags, workspaceSlug]);

  const setField = <K extends keyof TFields>(key: K, value: TFields[K]) =>
    setFields((current) => ({ ...current, [key]: value }));

  const handleSubmit = async () => {
    const fieldErrors = Object.fromEntries(
      Object.entries(validateReleaseFields(fields)).map(([key, value]) => [key, t(value)])
    );
    setErrors(fieldErrors);
    if (Object.keys(fieldErrors).length > 0) return;
    setIsSubmitting(true);
    let current = saved;
    try {
      const payload = payloadOf(fields, current);
      if (!current) current = await createRelease(workspaceSlug, payload);
      else if (Object.keys(payload).length > 0) current = await updateRelease(workspaceSlug, current.id, payload);
      setSaved(current);
      const before = current.label_ids ?? [];
      const changed = before.length !== fields.label_ids.length || fields.label_ids.some((id) => !before.includes(id));
      if (changed) await setReleaseLabels(workspaceSlug, current.id, fields.label_ids);
      setToast({ type: "success", title: t(isEdit ? "releases.toasts.updated" : "releases.toasts.created") });
      onSaved?.(current);
      onClose();
    } catch (error) {
      setToast({
        type: "error",
        title: t(isEdit || current ? "releases.toasts.update_failed" : "releases.toasts.create_failed"),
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
                {release ? t("releases.form.edit_title", { name: release.name }) : t("releases.form.create_title")}
              </DialogTitle>
            </DialogHeading>
          </DialogHeader>
          <DialogBody>
            <form
              id="release-form"
              className="flex flex-col gap-4"
              noValidate
              onSubmit={(event) => {
                event.preventDefault();
                void handleSubmit();
              }}
            >
              <InputField
                id="release-name"
                name="name"
                size="lg"
                orientation="vertical"
                label={t("planning.fields.name")}
                required
                autoComplete="off"
                maxLength={255}
                value={fields.name}
                disabled={isSubmitting}
                onChange={(event) => setField("name", event.target.value)}
                {...(errors.name ? { error: errors.name } : {})}
              />
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <SelectField<TReleaseStatus>
                  label={t("releases.fields.status")}
                  size="lg"
                  width="auto"
                  options={RELEASE_STATUSES.map((status) => ({ value: status, label: t(`releases.status.${status}`) }))}
                  value={fields.status}
                  disabled={isSubmitting}
                  onValueChange={(value) => value && setField("status", value)}
                />
                <InputField
                  id="release-date"
                  name="release_date"
                  size="lg"
                  orientation="vertical"
                  type="date"
                  label={t("releases.fields.release_date")}
                  value={fields.release_date}
                  disabled={isSubmitting}
                  onChange={(event) => setField("release_date", event.target.value)}
                />
                <SelectField<string>
                  label={t("releases.fields.tag")}
                  size="lg"
                  width="auto"
                  options={[
                    { value: NONE, label: t("releases.fields.no_tag") },
                    ...(tags ?? []).map((tag) => ({ value: tag.id, label: tag.version })),
                  ]}
                  value={fields.tag || NONE}
                  disabled={isSubmitting}
                  onValueChange={(value) => setField("tag", !value || value === NONE ? null : value)}
                />
                <PlanningLeadSelect
                  workspaceSlug={workspaceSlug}
                  value={fields.lead}
                  disabled={isSubmitting}
                  onChange={(lead) => setField("lead", lead)}
                />
              </div>
              {(labels ?? []).length > 0 && (
                <SelectField<string, true>
                  label={t("releases.fields.labels")}
                  size="lg"
                  width="auto"
                  multiple
                  placeholder={t("releases.fields.no_labels")}
                  options={(labels ?? []).map((label) => ({ value: label.id, label: label.name }))}
                  value={fields.label_ids}
                  disabled={isSubmitting}
                  onValueChange={(next) => setField("label_ids", next ?? [])}
                />
              )}
              <CheckboxField
                size="md"
                label={t("releases.fields.is_prerelease")}
                checked={fields.is_prerelease}
                disabled={isSubmitting}
                onCheckedChange={(checked) => setField("is_prerelease", !!checked)}
              />
              {!isEdit && (
                <TextAreaField
                  id="release-description"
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
            form="release-form"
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
