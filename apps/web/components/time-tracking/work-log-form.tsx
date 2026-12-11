/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useState } from "react";
// plane imports
import { Button } from "@makeplane/propel/components/button";
import { InputField } from "@makeplane/propel/components/input-field";
import { useTranslation } from "@plane/i18n";
import type { TWorkLog, TWorkLogPayload } from "@plane/types";
// local imports
import { formatDuration, parseDuration } from "./duration";
import { toISODate } from "./helpers";

type Props = {
  /** The log being edited; a new log when left out. */
  log?: TWorkLog;
  /** A unique prefix for the inputs' ids. */
  idPrefix: string;
  /** Sends the payload; a rejection leaves the form open with the error shown by the caller. */
  onSubmit: (payload: TWorkLogPayload) => Promise<void>;
  onCancel: () => void;
};

const tomorrow = () => {
  const now = new Date();
  return toISODate(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1));
};

/**
 * Log time, or edit a log: how long (typed as "1h 30m", "90m", "1.5h" or "1:30"), the day the work was done (today by
 * default) and a note. An edit sends only the fields that changed.
 */
export function WorkLogForm({ log, idPrefix, onSubmit, onCancel }: Props) {
  const { t } = useTranslation();
  const [duration, setDuration] = useState(log ? formatDuration(log.duration) : "");
  const [day, setDay] = useState(log?.logged_on ?? toISODate(new Date()));
  const [note, setNote] = useState(log?.description ?? "");
  const [errors, setErrors] = useState<{ duration?: string; day?: string }>({});
  const [isSubmitting, setIsSubmitting] = useState(false);

  const submit = async () => {
    const minutes = parseDuration(duration);
    const nextErrors: { duration?: string; day?: string } = {};
    if (minutes === null) nextErrors.duration = t("time_logs.form.duration_invalid");
    if (!day) nextErrors.day = t("time_logs.form.day_required");
    else if (day > tomorrow()) nextErrors.day = t("time_logs.form.day_future");
    setErrors(nextErrors);
    if (minutes === null || nextErrors.day) return;

    const payload: TWorkLogPayload = {};
    if (!log || minutes !== log.duration) payload.duration = minutes;
    if (!log || day !== log.logged_on) payload.logged_on = day;
    if (!log ? note.trim() : note.trim() !== log.description) payload.description = note.trim();
    if (log && Object.keys(payload).length === 0) {
      onCancel();
      return;
    }
    setIsSubmitting(true);
    try {
      await onSubmit(payload);
    } catch {
      // The caller has shown why; the form stays open to fix it.
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <form
      className="flex flex-col gap-2 rounded-md border border-subtle p-2"
      aria-label={log ? t("time_logs.form.edit_title") : t("time_logs.form.create_title")}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <div className="grid grid-cols-2 gap-2">
        <InputField
          id={`${idPrefix}-duration`}
          name="duration"
          size="md"
          orientation="vertical"
          label={t("time_logs.form.duration")}
          placeholder={t("time_logs.form.duration_placeholder")}
          hint={errors.duration ? undefined : t("time_logs.form.duration_hint")}
          error={errors.duration}
          required
          value={duration}
          disabled={isSubmitting}
          onChange={(event) => setDuration(event.target.value)}
        />
        <InputField
          id={`${idPrefix}-day`}
          name="logged_on"
          type="date"
          size="md"
          orientation="vertical"
          label={t("time_logs.form.day")}
          error={errors.day}
          required
          max={tomorrow()}
          value={day}
          disabled={isSubmitting}
          onChange={(event) => setDay(event.target.value)}
        />
      </div>
      <InputField
        id={`${idPrefix}-note`}
        name="description"
        size="md"
        orientation="vertical"
        label={t("time_logs.form.note")}
        placeholder={t("time_logs.form.note_placeholder")}
        maxLength={10000}
        value={note}
        disabled={isSubmitting}
        onChange={(event) => setNote(event.target.value)}
      />
      <div className="flex justify-end gap-2">
        <Button
          variant="ghost"
          size="sm"
          stretch="auto"
          label={t("common.cancel")}
          disabled={isSubmitting}
          onClick={onCancel}
        />
        <Button
          type="submit"
          variant="primary"
          size="sm"
          stretch="auto"
          label={log ? t("time_logs.form.save") : t("time_logs.form.log")}
          loading={isSubmitting}
        />
      </div>
    </form>
  );
}
