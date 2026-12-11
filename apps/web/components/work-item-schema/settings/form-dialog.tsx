/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { ReactNode } from "react";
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
import { useTranslation } from "@plane/i18n";

type Props = {
  id: string;
  title: string;
  description?: string;
  submitLabel: string;
  isSubmitting: boolean;
  /** The API's refusal, shown above the buttons. */
  error?: string;
  submitDisabled?: boolean;
  onSubmit: () => void;
  onClose: () => void;
  children: ReactNode;
};

/** The dialog every settings form here uses: a title, the fields, the API's refusal, Cancel and Submit. */
export function SchemaFormDialog(props: Props) {
  const { id, title, description, submitLabel, isSubmitting, error, submitDisabled, onSubmit, onClose, children } =
    props;
  const { t } = useTranslation();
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
              <DialogTitle>{title}</DialogTitle>
              {description && <DialogDescription>{description}</DialogDescription>}
            </DialogHeading>
          </DialogHeader>
          <DialogBody>
            <form
              id={id}
              className="flex flex-col gap-4"
              noValidate
              onSubmit={(event) => {
                event.preventDefault();
                if (!isSubmitting && !submitDisabled) onSubmit();
              }}
            >
              {children}
              {error && (
                <p role="alert" className="text-body-xs-regular text-danger-primary">
                  {error}
                </p>
              )}
            </form>
          </DialogBody>
        </DialogMain>
        <DialogActions>
          <Button
            type="button"
            variant="secondary"
            size="md"
            stretch="auto"
            label={t("common.cancel")}
            onClick={onClose}
            disabled={isSubmitting}
          />
          <Button
            type="submit"
            form={id}
            variant="primary"
            size="md"
            stretch="auto"
            label={submitLabel}
            loading={isSubmitting}
            disabled={isSubmitting || submitDisabled}
          />
        </DialogActions>
      </DialogContent>
    </Dialog>
  );
}
