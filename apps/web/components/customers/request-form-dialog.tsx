/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useState } from "react";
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
import { TextAreaField } from "@makeplane/propel/components/text-area-field";
import { setToast } from "@plane/blocks/toast";
import { useTranslation } from "@plane/i18n";
import type { TCustomerRequest, TCustomerRequestPayload } from "@plane/types";
// local imports
import { customerErrorMessage, isValidUrl, textToHtml } from "./helpers";

type Props = {
  /** The request to edit; left out to add one. */
  request?: TCustomerRequest;
  /** Saves the request; a refusal is thrown. */
  onSubmit: (data: TCustomerRequestPayload) => Promise<unknown>;
  onClose: () => void;
};

/** Adds a customer request (name, link, description) or changes one. An edit sends only what changed. */
export function CustomerRequestFormDialog({ request, onSubmit, onClose }: Props) {
  const { t } = useTranslation();
  const isEdit = !!request;
  const [name, setName] = useState(request?.name ?? "");
  const [link, setLink] = useState(request?.link ?? "");
  const [description, setDescription] = useState(request?.description_stripped ?? "");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleSubmit = async () => {
    const next: Record<string, string> = {};
    if (!name.trim()) next.name = t("customers.requests.form.name_required");
    if (link.trim() && !isValidUrl(link)) next.link = t("customers.form.validation.url_invalid");
    setErrors(next);
    if (Object.keys(next).length > 0) return;

    const data: TCustomerRequestPayload = {};
    if (!request || name.trim() !== request.name) data.name = name.trim();
    if (!request || link.trim() !== (request.link ?? "")) data.link = link.trim() || null;
    if (!request ? !!description.trim() : description.trim() !== (request.description_stripped ?? "").trim())
      data.description_html = textToHtml(description);
    if (request && Object.keys(data).length === 0) {
      onClose();
      return;
    }
    setIsSubmitting(true);
    try {
      await onSubmit(data);
      setToast({
        type: "success",
        title: t(isEdit ? "customers.requests.toasts.updated" : "customers.requests.toasts.created"),
      });
      onClose();
    } catch (error) {
      setToast({
        type: "error",
        title: t(isEdit ? "customers.requests.toasts.update_failed" : "customers.requests.toasts.create_failed"),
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
              <DialogTitle>
                {request
                  ? t("customers.requests.form.edit_title", { name: request.name })
                  : t("customers.requests.form.create_title")}
              </DialogTitle>
            </DialogHeading>
          </DialogHeader>
          <DialogBody>
            <form
              id="customer-request-form"
              className="flex flex-col gap-4"
              noValidate
              onSubmit={(event) => {
                event.preventDefault();
                void handleSubmit();
              }}
            >
              <InputField
                id="customer-request-name"
                name="name"
                size="lg"
                orientation="vertical"
                label={t("customers.requests.form.name")}
                placeholder={t("customers.requests.form.name_placeholder")}
                required
                autoComplete="off"
                maxLength={255}
                value={name}
                disabled={isSubmitting}
                onChange={(event) => setName(event.target.value)}
                {...(errors.name ? { error: errors.name } : {})}
              />
              <InputField
                id="customer-request-link"
                name="link"
                size="lg"
                orientation="vertical"
                type="url"
                label={t("customers.requests.form.link")}
                placeholder="https://"
                autoComplete="off"
                value={link}
                disabled={isSubmitting}
                onChange={(event) => setLink(event.target.value)}
                {...(errors.link ? { error: errors.link } : {})}
              />
              <TextAreaField
                id="customer-request-description"
                name="description"
                size="lg"
                resize="none"
                autoResize
                maxRows={8}
                label={t("customers.requests.form.description")}
                value={description}
                disabled={isSubmitting}
                onChange={(event) => setDescription(event.target.value)}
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
            form="customer-request-form"
            variant="primary"
            size="md"
            stretch="auto"
            loading={isSubmitting}
            label={t(
              isEdit
                ? isSubmitting
                  ? "customers.form.saving"
                  : "customers.form.save"
                : isSubmitting
                  ? "customers.form.creating"
                  : "customers.requests.add"
            )}
          />
        </DialogActions>
      </DialogContent>
    </Dialog>
  );
}
