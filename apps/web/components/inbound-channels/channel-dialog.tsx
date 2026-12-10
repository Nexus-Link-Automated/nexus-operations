/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useState } from "react";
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
import { Switch } from "@makeplane/propel/components/switch";
import { TextAreaField } from "@makeplane/propel/components/text-area-field";
import { setToast } from "@plane/blocks/toast";
import { useTranslation } from "@plane/i18n";
import type { TInboundChannel, TInboundChannelInput, TInboundChannelKind } from "@plane/types";
// local imports
import { FormFieldsEditor } from "./form-fields-editor";
import type { TChannelDraft } from "./helpers";
import {
  draftFor,
  formFieldRowErrors,
  inboundErrorMessage,
  inboundFieldErrors,
  toInput,
  validateFormFields,
} from "./helpers";

type Props = {
  kind: TInboundChannelKind;
  /** The channel being edited; absent when adding one. */
  channel?: TInboundChannel;
  /** Saves; a refusal is thrown and shown in the dialog. */
  onSave: (input: TInboundChannelInput) => Promise<unknown>;
  onClose: () => void;
};

function Toggle({
  label,
  hint,
  checked,
  onChange,
  disabled,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="flex flex-col">
        <span className="text-body-sm-medium text-primary">{label}</span>
        {hint && <span className="text-body-xs-regular text-tertiary">{hint}</span>}
      </div>
      <Switch size="md" checked={checked} onCheckedChange={onChange} disabled={disabled} aria-label={label} />
    </div>
  );
}

/** Adds or edits a channel: its kind's settings, the shared switches and (for a form) the form builder. */
export function ChannelDialog({ kind, channel, onSave, onClose }: Props) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<TChannelDraft>(() => draftFor(kind, channel));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [rowErrors, setRowErrors] = useState<Record<number, string>>({});
  const [isSubmitting, setIsSubmitting] = useState(false);
  const set = <K extends keyof TChannelDraft>(key: K, value: TChannelDraft[K]) =>
    setDraft((current) => ({ ...current, [key]: value }));
  const error = (key: string) => (errors[key] ? { error: errors[key] } : {});
  const isEdit = !!channel;

  const handleSubmit = async () => {
    const found: Record<string, string> = {};
    const foundRows: Record<number, string> = {};
    if (!draft.name.trim()) found.name = t("intake_channels.errors.required");
    if (draft.kind === "form") {
      const checked = validateFormFields(draft.form_fields);
      if (checked.form) found.form_fields = t(`intake_channels.form.errors.${checked.form}`);
      for (const [index, keys] of Object.entries(checked.rows))
        foundRows[Number(index)] = keys.map((key) => t(`intake_channels.form.errors.${key}`)).join(" ");
    }
    setErrors(found);
    setRowErrors(foundRows);
    if (Object.keys(found).length > 0 || Object.keys(foundRows).length > 0) return;
    setIsSubmitting(true);
    try {
      await onSave(toInput(draft, channel));
      setToast({ type: "success", title: t(isEdit ? "intake_channels.toasts.saved" : "intake_channels.toasts.added") });
      onClose();
    } catch (caught) {
      setErrors(inboundFieldErrors(caught));
      setRowErrors(formFieldRowErrors(caught));
      setToast({
        type: "error",
        title: t("intake_channels.toasts.save_failed"),
        message: inboundErrorMessage(t, caught),
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  // Errors about the list as a whole; per-field ones are shown on their row.
  const formFieldErrors = errors.form_fields;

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
                {t(isEdit ? "intake_channels.dialog.edit_title" : `intake_channels.dialog.add_title.${draft.kind}`)}
              </DialogTitle>
              <DialogDescription>{t(`intake_channels.kinds_hint.${draft.kind}`)}</DialogDescription>
            </DialogHeading>
          </DialogHeader>
          <DialogBody>
            <form
              id="inbound-channel-form"
              className="flex max-h-[60vh] flex-col gap-4 overflow-y-auto pr-1"
              noValidate
              onSubmit={(event) => {
                event.preventDefault();
                void handleSubmit();
              }}
            >
              <InputField
                id="inbound-channel-name"
                size="lg"
                orientation="vertical"
                label={t("intake_channels.fields.name")}
                value={draft.name}
                maxLength={255}
                disabled={isSubmitting}
                {...error("name")}
                onChange={(event) => set("name", event.target.value)}
              />
              {draft.kind === "imap" && (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <InputField
                    size="lg"
                    orientation="vertical"
                    label={t("intake_channels.fields.imap_host")}
                    placeholder="imap.example.com"
                    value={draft.imap_host}
                    disabled={isSubmitting}
                    {...error("imap_host")}
                    onChange={(event) => set("imap_host", event.target.value)}
                  />
                  <InputField
                    size="lg"
                    orientation="vertical"
                    type="number"
                    label={t("intake_channels.fields.imap_port")}
                    value={draft.imap_port}
                    disabled={isSubmitting}
                    {...error("imap_port")}
                    onChange={(event) => set("imap_port", event.target.value)}
                  />
                  <SelectField<string>
                    label={t("intake_channels.fields.imap_security")}
                    size="lg"
                    width="auto"
                    options={[
                      { value: "ssl", label: t("intake_channels.security.ssl") },
                      { value: "starttls", label: t("intake_channels.security.starttls") },
                    ]}
                    value={draft.imap_security}
                    disabled={isSubmitting}
                    onValueChange={(value) => set("imap_security", value === "starttls" ? "starttls" : "ssl")}
                  />
                  <InputField
                    size="lg"
                    orientation="vertical"
                    label={t("intake_channels.fields.imap_username")}
                    autoComplete="off"
                    value={draft.imap_username}
                    disabled={isSubmitting}
                    {...error("imap_username")}
                    onChange={(event) => set("imap_username", event.target.value)}
                  />
                  <InputField
                    size="lg"
                    orientation="vertical"
                    type="password"
                    autoComplete="new-password"
                    label={t("intake_channels.fields.imap_password")}
                    placeholder={channel?.has_password ? t("intake_channels.fields.secret_kept") : ""}
                    value={draft.imap_password}
                    disabled={isSubmitting}
                    {...error("imap_password")}
                    onChange={(event) => set("imap_password", event.target.value)}
                  />
                  <InputField
                    size="lg"
                    orientation="vertical"
                    label={t("intake_channels.fields.imap_folder")}
                    value={draft.imap_folder}
                    disabled={isSubmitting}
                    {...error("imap_folder")}
                    onChange={(event) => set("imap_folder", event.target.value)}
                  />
                  <InputField
                    size="lg"
                    orientation="vertical"
                    label={t("intake_channels.fields.imap_processed_folder")}
                    placeholder={t("intake_channels.fields.processed_folder_hint")}
                    value={draft.imap_processed_folder}
                    disabled={isSubmitting}
                    {...error("imap_processed_folder")}
                    onChange={(event) => set("imap_processed_folder", event.target.value)}
                  />
                  <InputField
                    size="lg"
                    orientation="vertical"
                    type="number"
                    label={t("intake_channels.fields.poll_interval_seconds")}
                    value={draft.poll_interval_seconds}
                    disabled={isSubmitting}
                    {...error("poll_interval_seconds")}
                    onChange={(event) => set("poll_interval_seconds", event.target.value)}
                  />
                </div>
              )}
              {draft.kind === "webhook" && (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <SelectField<string>
                    label={t("intake_channels.fields.webhook_format")}
                    size="lg"
                    width="auto"
                    options={(["generic", "postmark", "mailgun"] as const).map((value) => ({
                      value,
                      label: t(`intake_channels.formats.${value}`),
                    }))}
                    value={draft.webhook_format}
                    disabled={isSubmitting}
                    onValueChange={(value) =>
                      set("webhook_format", (value as TChannelDraft["webhook_format"]) || "generic")
                    }
                  />
                  {draft.webhook_format === "mailgun" && (
                    <InputField
                      size="lg"
                      orientation="vertical"
                      type="password"
                      autoComplete="off"
                      label={t("intake_channels.fields.mailgun_signing_key")}
                      placeholder={channel?.has_signing_key ? t("intake_channels.fields.secret_kept") : ""}
                      value={draft.mailgun_signing_key}
                      disabled={isSubmitting}
                      {...error("mailgun_signing_key")}
                      onChange={(event) => set("mailgun_signing_key", event.target.value)}
                    />
                  )}
                </div>
              )}
              {draft.kind === "form" && (
                <>
                  <InputField
                    size="lg"
                    orientation="vertical"
                    label={t("intake_channels.fields.form_title")}
                    value={draft.form_title}
                    maxLength={255}
                    disabled={isSubmitting}
                    {...error("form_title")}
                    onChange={(event) => set("form_title", event.target.value)}
                  />
                  <TextAreaField
                    size="lg"
                    label={t("intake_channels.fields.form_description")}
                    value={draft.form_description}
                    maxLength={5000}
                    autoResize
                    maxRows={6}
                    disabled={isSubmitting}
                    {...error("form_description")}
                    onChange={(event) => set("form_description", event.target.value)}
                  />
                  <TextAreaField
                    size="lg"
                    label={t("intake_channels.fields.form_success_message")}
                    value={draft.form_success_message}
                    maxLength={2000}
                    autoResize
                    maxRows={4}
                    disabled={isSubmitting}
                    {...error("form_success_message")}
                    onChange={(event) => set("form_success_message", event.target.value)}
                  />
                  <FormFieldsEditor
                    fields={draft.form_fields}
                    disabled={isSubmitting}
                    error={formFieldErrors || undefined}
                    rowErrors={rowErrors}
                    onChange={(fields) => {
                      set("form_fields", fields);
                      // Row errors are by position: stale once a row moves or goes.
                      setRowErrors({});
                    }}
                  />
                </>
              )}
              <div className="flex flex-col gap-3 border-t border-subtle pt-3">
                <Toggle
                  label={t("intake_channels.fields.is_enabled")}
                  checked={draft.is_enabled}
                  disabled={isSubmitting}
                  onChange={(checked) => set("is_enabled", checked)}
                />
                <Toggle
                  label={t("intake_channels.fields.match_customers")}
                  hint={t("intake_channels.fields.match_customers_hint")}
                  checked={draft.match_customers}
                  disabled={isSubmitting}
                  onChange={(checked) => set("match_customers", checked)}
                />
                <Toggle
                  label={t("intake_channels.fields.ai_triage")}
                  hint={t("intake_channels.fields.ai_triage_hint")}
                  checked={draft.ai_triage}
                  disabled={isSubmitting}
                  onChange={(checked) => set("ai_triage", checked)}
                />
                <Toggle
                  label={t("intake_channels.fields.auto_apply_suggestions")}
                  hint={t("intake_channels.fields.auto_apply_hint")}
                  checked={draft.auto_apply_suggestions}
                  disabled={isSubmitting || !draft.ai_triage}
                  onChange={(checked) => set("auto_apply_suggestions", checked)}
                />
              </div>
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
            variant="primary"
            size="md"
            stretch="auto"
            type="submit"
            form="inbound-channel-form"
            label={isSubmitting ? t("intake_channels.dialog.saving") : t("intake_channels.dialog.save")}
            disabled={isSubmitting}
          />
        </DialogActions>
      </DialogContent>
    </Dialog>
  );
}
