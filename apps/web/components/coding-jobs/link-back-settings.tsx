/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { SelectField } from "@makeplane/propel/components/select-field";
import { Switch } from "@makeplane/propel/components/switch";
import { useTranslation } from "@plane/i18n";
import type { TProjectCodingSettings, TProjectCodingSettingsUpdate } from "@plane/types";
// components
import { SettingsControlItem } from "@/components/settings/control-item";

export type TLinkBackForm = Required<
  Pick<
    TProjectCodingSettingsUpdate,
    "done_state" | "retry_on_ci_failure" | "ci_retry_limit" | "follow_up_on_review" | "follow_up_limit" | "issue_sync"
  >
>;

type Props = {
  form: TLinkBackForm;
  settings: TProjectCodingSettings;
  states: { id: string; name: string }[] | undefined;
  disabled: boolean;
  fieldErrors: Record<string, string>;
  onChange: (patch: Partial<TLinkBackForm>) => void;
};

/** The picker's value for "no state chosen: the first completed state". */
const FIRST_COMPLETED = "__first_completed__";
export const CI_RETRY_LIMITS = [1, 2, 3, 4, 5];
export const FOLLOW_UP_LIMITS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

/**
 * What the CRM does when GitHub reports on a pull request a coding job opened: where a merged one moves the work
 * item, whether failed checks or a review asking for changes start a follow-up job, and GitHub issue sync.
 */
export function CodingLinkBackSettings({ form, settings, states, disabled, fieldErrors, onChange }: Props) {
  const { t } = useTranslation();
  // A chosen state that was deleted since counts as unset, as the API resolves it.
  const doneValue =
    form.done_state && (!states || states.some((state) => state.id === form.done_state))
      ? form.done_state
      : FIRST_COMPLETED;
  const resolved = settings.columns.done;
  const doneHint = !resolved
    ? t("coding_jobs.link_back.done_none")
    : t(resolved.chosen ? "coding_jobs.settings.resolves_to" : "coding_jobs.link_back.done_first", {
        state: resolved.name,
      });

  return (
    <section className="flex flex-col gap-6" data-testid="coding-link-back-settings">
      <div className="flex flex-col gap-1">
        <h4 className="text-body-md-medium text-primary">{t("coding_jobs.link_back.title")}</h4>
        <p className="text-body-xs-regular text-tertiary">{t("coding_jobs.link_back.description")}</p>
      </div>

      <SelectField<string>
        label={t("coding_jobs.link_back.done_state")}
        description={t("coding_jobs.link_back.done_state_hint")}
        hint={doneHint}
        size="lg"
        width="auto"
        options={[
          { value: FIRST_COMPLETED, label: t("coding_jobs.link_back.done_default") },
          ...(states ?? []).map((state) => ({ value: state.id, label: state.name })),
        ]}
        value={doneValue}
        onValueChange={(value) => onChange({ done_state: !value || value === FIRST_COMPLETED ? null : value })}
        disabled={disabled}
        {...(fieldErrors.done_state ? { error: fieldErrors.done_state } : {})}
      />

      <SettingsControlItem
        title={t("coding_jobs.link_back.retry_on_ci_failure")}
        description={t("coding_jobs.link_back.retry_on_ci_failure_description")}
        control={
          <Switch
            size="md"
            checked={form.retry_on_ci_failure}
            onCheckedChange={(checked) => onChange({ retry_on_ci_failure: checked })}
            disabled={disabled}
            aria-label={t("coding_jobs.link_back.retry_on_ci_failure")}
          />
        }
      />
      {form.retry_on_ci_failure && (
        <SelectField<string>
          label={t("coding_jobs.link_back.ci_retry_limit")}
          size="lg"
          width="auto"
          options={CI_RETRY_LIMITS.map((value) => ({ value: String(value), label: String(value) }))}
          value={String(form.ci_retry_limit)}
          onValueChange={(value) => value && onChange({ ci_retry_limit: Number(value) })}
          disabled={disabled}
          {...(fieldErrors.ci_retry_limit ? { error: fieldErrors.ci_retry_limit } : {})}
        />
      )}

      <SettingsControlItem
        title={t("coding_jobs.link_back.follow_up_on_review")}
        description={t("coding_jobs.link_back.follow_up_on_review_description")}
        control={
          <Switch
            size="md"
            checked={form.follow_up_on_review}
            onCheckedChange={(checked) => onChange({ follow_up_on_review: checked })}
            disabled={disabled}
            aria-label={t("coding_jobs.link_back.follow_up_on_review")}
          />
        }
      />
      {(form.retry_on_ci_failure || form.follow_up_on_review) && (
        <SelectField<string>
          label={t("coding_jobs.link_back.follow_up_limit")}
          description={t("coding_jobs.link_back.follow_up_limit_hint")}
          size="lg"
          width="auto"
          options={FOLLOW_UP_LIMITS.map((value) => ({ value: String(value), label: String(value) }))}
          value={String(form.follow_up_limit)}
          onValueChange={(value) => value && onChange({ follow_up_limit: Number(value) })}
          disabled={disabled}
          {...(fieldErrors.follow_up_limit ? { error: fieldErrors.follow_up_limit } : {})}
        />
      )}

      <div className="flex flex-col gap-1.5">
        <SettingsControlItem
          title={t("coding_jobs.link_back.issue_sync")}
          description={t("coding_jobs.link_back.issue_sync_description")}
          control={
            <Switch
              size="md"
              checked={form.issue_sync}
              onCheckedChange={(checked) => onChange({ issue_sync: checked })}
              disabled={disabled}
              aria-label={t("coding_jobs.link_back.issue_sync")}
            />
          }
        />
        {fieldErrors.issue_sync && (
          <p role="alert" className="text-body-xs-regular text-danger-primary">
            {fieldErrors.issue_sync}
          </p>
        )}
        {settings.issue_sync && settings.issue_sync_error && (
          <p role="alert" className="text-body-xs-regular break-words text-danger-primary">
            {t("coding_jobs.link_back.issue_sync_error", { error: settings.issue_sync_error })}
          </p>
        )}
      </div>
    </section>
  );
}
