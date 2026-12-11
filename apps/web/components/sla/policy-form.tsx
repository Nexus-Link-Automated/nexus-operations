/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useState } from "react";
import { observer } from "mobx-react";
// plane imports
import { Button } from "@makeplane/propel/components/button";
import { CheckboxField } from "@makeplane/propel/components/checkbox-field";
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
import { setToast } from "@plane/blocks/toast";
import { useTranslation } from "@plane/i18n";
import type { TSlaBusinessHours, TSlaPauseState, TSlaPolicy, TSlaPriority, TSlaStateGroup } from "@plane/types";
// components
import { TimezoneSelect } from "@/components/global/timezone-select";
// hooks
import { useSlaPolicy } from "@/hooks/store/use-sla-policy";
// local imports
import type { TSlaPolicyForm } from "./helpers";
import {
  SLA_PRIORITIES,
  WEEKDAYS,
  emptyPolicy,
  errorsUnder,
  formToPayload,
  joinMinutes,
  policyToForm,
  slaErrorMessage,
  slaFieldErrors,
  splitMinutes,
} from "./helpers";

export type TOption = { value: string; label: string };

type Props = {
  workspaceSlug: string;
  /** The policy to change; none to create one. */
  policy?: TSlaPolicy;
  projects: TOption[];
  channels: TOption[];
  defaultTimezone?: string;
  onClose: () => void;
};

const GROUPS: TSlaStateGroup[] = ["backlog", "unstarted", "started", "triage"];
const ANY = "__any__";
const NONE = "__none__";

/** `list` with `value` added (`on`) or removed. */
const toggleIn = <T,>(list: T[] | undefined, value: T, on: boolean): T[] =>
  on ? [...(list ?? []).filter((item) => item !== value), value] : (list ?? []).filter((item) => item !== value);

function FieldError({ message }: { message: string | undefined }) {
  if (!message) return null;
  return <p className="text-body-xs-regular text-danger-primary">{message}</p>;
}

function DurationInput({
  id,
  label,
  minutes,
  disabled,
  error,
  onChange,
}: {
  id: string;
  label: string;
  minutes: number | null;
  disabled: boolean;
  error?: string;
  onChange: (minutes: number | null) => void;
}) {
  const { t } = useTranslation();
  const { hours, minutes: rest } = splitMinutes(minutes);
  return (
    <fieldset className="flex flex-col gap-1" disabled={disabled}>
      <legend className="text-body-xs-medium text-secondary">{label}</legend>
      <div className="flex gap-2">
        <InputField
          id={`${id}-hours`}
          name={`${id}-hours`}
          type="number"
          size="lg"
          orientation="vertical"
          label={t("sla.form.hours")}
          value={minutes ? String(hours) : ""}
          disabled={disabled}
          onChange={(event) => onChange(joinMinutes(Number(event.target.value), rest))}
        />
        <InputField
          id={`${id}-minutes`}
          name={`${id}-minutes`}
          type="number"
          size="lg"
          orientation="vertical"
          label={t("sla.form.minutes")}
          value={minutes ? String(rest) : ""}
          disabled={disabled}
          onChange={(event) => onChange(joinMinutes(hours, Number(event.target.value)))}
        />
      </div>
      <FieldError message={error} />
    </fieldset>
  );
}

/**
 * Create or change an SLA policy: name, targets, what it applies to, open hours (24/7 or business hours in a time
 * zone with holidays), the states that pause it, the warning threshold and the default escalation. The API checks
 * everything; its field errors show next to each field.
 */
export const SlaPolicyFormDialog = observer(function SlaPolicyFormDialog({
  workspaceSlug,
  policy,
  projects,
  channels,
  defaultTimezone = "UTC",
  onClose,
}: Props) {
  const { t } = useTranslation();
  const { createPolicy, updatePolicy } = useSlaPolicy();
  const [form, setForm] = useState<TSlaPolicyForm>(() =>
    policy ? policyToForm(policy) : emptyPolicy(defaultTimezone)
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);

  const set = <K extends keyof TSlaPolicyForm>(key: K, value: TSlaPolicyForm[K]) =>
    setForm((current) => ({ ...current, [key]: value }));
  const setMatch = (patch: Partial<TSlaPolicyForm["match"]>) =>
    setForm((current) => ({ ...current, match: { ...current.match, ...patch } }));
  const setEscalation = (patch: Partial<TSlaPolicyForm["escalation"]>) =>
    setForm((current) => ({ ...current, escalation: { ...current.escalation, ...patch } }));

  const setHours = (index: number, patch: Partial<TSlaBusinessHours>) =>
    set(
      "business_hours",
      form.business_hours.map((row, i) => (i === index ? { ...row, ...patch } : row))
    );
  const setPause = (index: number, entry: TSlaPauseState) =>
    set(
      "pause_states",
      form.pause_states.map((row, i) => (i === index ? entry : row))
    );
  const properties = form.match.customer_properties ?? [];

  const save = async () => {
    const payload = formToPayload(form);
    const local: Record<string, string> = {};
    if (!payload.name) local.name = t("sla.form.name_required");
    if (!payload.first_response_minutes && !payload.resolution_minutes)
      local.first_response_minutes = t("sla.form.target_required");
    setErrors(local);
    setError(undefined);
    if (Object.keys(local).length) return;
    setBusy(true);
    try {
      if (policy) await updatePolicy(workspaceSlug, policy.id, payload);
      else await createPolicy(workspaceSlug, payload);
      setToast({ type: "success", title: t(policy ? "sla.toasts.updated" : "sla.toasts.created") });
      onClose();
    } catch (caught) {
      setErrors(slaFieldErrors(caught));
      setError(slaErrorMessage(t, caught));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent size="lg">
        <DialogMain>
          <DialogHeader>
            <DialogHeading>
              <DialogTitle>{t(policy ? "sla.form.edit_title" : "sla.form.new_title")}</DialogTitle>
              <DialogDescription>{t("sla.form.description")}</DialogDescription>
            </DialogHeading>
          </DialogHeader>
          <DialogBody>
            <form
              id="sla-policy-form"
              className="flex flex-col gap-6"
              noValidate
              onSubmit={(event) => {
                event.preventDefault();
                void save();
              }}
            >
              <section className="flex flex-col gap-3">
                <InputField
                  id="sla-policy-name"
                  name="name"
                  size="lg"
                  orientation="vertical"
                  label={t("sla.form.name")}
                  value={form.name}
                  disabled={busy}
                  {...(errors.name ? { error: errors.name } : {})}
                  onChange={(event) => set("name", event.target.value)}
                />
                <InputField
                  id="sla-policy-description"
                  name="description"
                  size="lg"
                  orientation="vertical"
                  label={t("sla.form.policy_description")}
                  value={form.description}
                  disabled={busy}
                  onChange={(event) => set("description", event.target.value)}
                />
              </section>

              <section className="flex flex-col gap-3" aria-labelledby="sla-targets-heading">
                <h3 id="sla-targets-heading" className="text-body-sm-medium text-primary">
                  {t("sla.form.targets")}
                </h3>
                <div className="grid gap-3 sm:grid-cols-2">
                  <DurationInput
                    id="sla-first-response"
                    label={t("sla.metric.first_response")}
                    minutes={form.first_response_minutes}
                    disabled={busy}
                    error={errors.first_response_minutes}
                    onChange={(value) => set("first_response_minutes", value)}
                  />
                  <DurationInput
                    id="sla-resolution"
                    label={t("sla.metric.resolution")}
                    minutes={form.resolution_minutes}
                    disabled={busy}
                    error={errors.resolution_minutes}
                    onChange={(value) => set("resolution_minutes", value)}
                  />
                </div>
                <InputField
                  id="sla-warning-percent"
                  name="warning_percent"
                  type="number"
                  size="lg"
                  orientation="vertical"
                  label={t("sla.form.warning_percent")}
                  value={String(form.warning_percent)}
                  disabled={busy}
                  {...(errors.warning_percent ? { error: errors.warning_percent } : {})}
                  onChange={(event) => set("warning_percent", Number(event.target.value))}
                />
              </section>

              <section className="flex flex-col gap-3" aria-labelledby="sla-match-heading">
                <h3 id="sla-match-heading" className="text-body-sm-medium text-primary">
                  {t("sla.form.match")}
                </h3>
                <p className="text-body-xs-regular text-tertiary">{t("sla.form.match_hint")}</p>
                <fieldset className="flex flex-col gap-1" disabled={busy}>
                  <legend className="text-body-xs-medium text-secondary">{t("sla.form.priorities")}</legend>
                  <div className="flex flex-wrap gap-3">
                    {SLA_PRIORITIES.map((priority: TSlaPriority) => (
                      <CheckboxField
                        key={priority}
                        size="md"
                        label={t(`sla.priority.${priority}`)}
                        checked={!!form.match.priorities?.includes(priority)}
                        disabled={busy}
                        onCheckedChange={(checked) =>
                          setMatch({ priorities: toggleIn(form.match.priorities, priority, checked) })
                        }
                      />
                    ))}
                  </div>
                  <FieldError message={errorsUnder(errors, "match.priorities")} />
                </fieldset>
                <fieldset className="flex flex-col gap-1" disabled={busy}>
                  <legend className="text-body-xs-medium text-secondary">{t("sla.form.projects")}</legend>
                  {projects.length === 0 && (
                    <p className="text-body-xs-regular text-tertiary">{t("sla.form.nothing_to_pick")}</p>
                  )}
                  <div className="flex flex-wrap gap-3">
                    {projects.map((project) => (
                      <CheckboxField
                        key={project.value}
                        size="md"
                        label={project.label}
                        checked={!!form.match.project_ids?.includes(project.value)}
                        disabled={busy}
                        onCheckedChange={(checked) =>
                          setMatch({ project_ids: toggleIn(form.match.project_ids, project.value, checked) })
                        }
                      />
                    ))}
                  </div>
                  <FieldError message={errorsUnder(errors, "match.project_ids")} />
                </fieldset>
                <InputField
                  id="sla-customer-ids"
                  name="customer_ids"
                  size="lg"
                  orientation="vertical"
                  label={t("sla.form.customer_ids")}
                  hint={t("sla.form.customer_ids_hint")}
                  value={(form.match.customer_ids ?? []).join(", ")}
                  disabled={busy}
                  {...(errorsUnder(errors, "match.customer_ids")
                    ? { error: errorsUnder(errors, "match.customer_ids") }
                    : {})}
                  onChange={(event) =>
                    setMatch({
                      customer_ids: event.target.value
                        .split(",")
                        .map((item) => item.trim())
                        .filter(Boolean),
                    })
                  }
                />
                <fieldset className="flex flex-col gap-2" disabled={busy}>
                  <legend className="text-body-xs-medium text-secondary">{t("sla.form.customer_properties")}</legend>
                  {properties.map((condition, index) => (
                    // oxlint-disable-next-line react/no-array-index-key -- editable rows without ids; every input is controlled
                    <div key={index} className="flex flex-wrap items-end gap-2" data-testid="sla-property-row">
                      <InputField
                        id={`sla-property-${index}`}
                        name={`property-${index}`}
                        size="lg"
                        orientation="vertical"
                        label={t("sla.form.property_id")}
                        value={condition.property_id}
                        disabled={busy}
                        onChange={(event) =>
                          setMatch({
                            customer_properties: properties.map((item, i) =>
                              i === index ? { ...item, property_id: event.target.value } : item
                            ),
                          })
                        }
                      />
                      <InputField
                        id={`sla-property-values-${index}`}
                        name={`property-values-${index}`}
                        size="lg"
                        orientation="vertical"
                        label={t("sla.form.property_values")}
                        value={condition.values.join(", ")}
                        disabled={busy}
                        onChange={(event) =>
                          setMatch({
                            customer_properties: properties.map((item, i) =>
                              i === index ? { ...item, values: event.target.value.split(",") } : item
                            ),
                          })
                        }
                      />
                      <Button
                        variant="secondary"
                        size="sm"
                        stretch="auto"
                        label={t("sla.form.remove")}
                        onClick={() => setMatch({ customer_properties: properties.filter((_, i) => i !== index) })}
                      />
                    </div>
                  ))}
                  <Button
                    variant="secondary"
                    size="sm"
                    stretch="auto"
                    label={t("sla.form.add_property")}
                    disabled={busy}
                    onClick={() => setMatch({ customer_properties: [...properties, { property_id: "", values: [] }] })}
                  />
                  <FieldError message={errorsUnder(errors, "match.customer_properties")} />
                  <FieldError message={errors.match} />
                </fieldset>
              </section>

              <section className="flex flex-col gap-3" aria-labelledby="sla-hours-heading">
                <h3 id="sla-hours-heading" className="text-body-sm-medium text-primary">
                  {t("sla.form.open_time")}
                </h3>
                <CheckboxField
                  size="md"
                  label={t("sla.form.use_business_hours")}
                  checked={form.use_business_hours}
                  disabled={busy}
                  onCheckedChange={(checked) => set("use_business_hours", checked)}
                />
                {!form.use_business_hours && (
                  <p className="text-body-xs-regular text-tertiary">{t("sla.form.always_open")}</p>
                )}
                {form.use_business_hours && (
                  <>
                    <TimezoneSelect
                      value={form.timezone}
                      onChange={(value) => set("timezone", value)}
                      fieldLabel={t("sla.form.timezone")}
                      disabled={busy}
                    />
                    <fieldset className="flex flex-col gap-2" disabled={busy}>
                      <legend className="text-body-xs-medium text-secondary">{t("sla.form.business_hours")}</legend>
                      {form.business_hours.map((row, index) => (
                        // oxlint-disable-next-line react/no-array-index-key -- editable rows without ids; every input is controlled
                        <div key={index} className="flex flex-wrap items-end gap-2" data-testid="sla-hours-row">
                          <SelectField<string>
                            label={t("sla.form.weekday")}
                            size="lg"
                            width="auto"
                            options={WEEKDAYS.map((day) => ({ value: String(day), label: t(`sla.weekday.${day}`) }))}
                            value={String(row.weekday)}
                            onValueChange={(next) => next !== null && setHours(index, { weekday: Number(next) })}
                            disabled={busy}
                          />
                          <InputField
                            id={`sla-hours-start-${index}`}
                            name={`start-${index}`}
                            type="time"
                            size="lg"
                            orientation="vertical"
                            label={t("sla.form.start")}
                            value={row.start}
                            disabled={busy}
                            onChange={(event) => setHours(index, { start: event.target.value })}
                          />
                          <InputField
                            id={`sla-hours-end-${index}`}
                            name={`end-${index}`}
                            size="lg"
                            orientation="vertical"
                            label={t("sla.form.end")}
                            hint={t("sla.form.end_hint")}
                            value={row.end}
                            disabled={busy}
                            onChange={(event) => setHours(index, { end: event.target.value })}
                          />
                          <Button
                            variant="secondary"
                            size="sm"
                            stretch="auto"
                            label={t("sla.form.remove")}
                            onClick={() =>
                              set(
                                "business_hours",
                                form.business_hours.filter((_, i) => i !== index)
                              )
                            }
                          />
                        </div>
                      ))}
                      <Button
                        variant="secondary"
                        size="sm"
                        stretch="auto"
                        label={t("sla.form.add_hours")}
                        disabled={busy}
                        onClick={() =>
                          set("business_hours", [...form.business_hours, { weekday: 0, start: "09:00", end: "17:00" }])
                        }
                      />
                    </fieldset>
                    <fieldset className="flex flex-col gap-2" disabled={busy}>
                      <legend className="text-body-xs-medium text-secondary">{t("sla.form.holidays")}</legend>
                      {form.holidays.map((day, index) => (
                        // oxlint-disable-next-line react/no-array-index-key -- editable rows without ids; every input is controlled
                        <div key={index} className="flex items-end gap-2">
                          <InputField
                            id={`sla-holiday-${index}`}
                            name={`holiday-${index}`}
                            type="date"
                            size="lg"
                            orientation="vertical"
                            label={t("sla.form.holiday")}
                            value={day}
                            disabled={busy}
                            onChange={(event) =>
                              set(
                                "holidays",
                                form.holidays.map((item, i) => (i === index ? event.target.value : item))
                              )
                            }
                          />
                          <Button
                            variant="secondary"
                            size="sm"
                            stretch="auto"
                            label={t("sla.form.remove")}
                            onClick={() =>
                              set(
                                "holidays",
                                form.holidays.filter((_, i) => i !== index)
                              )
                            }
                          />
                        </div>
                      ))}
                      <Button
                        variant="secondary"
                        size="sm"
                        stretch="auto"
                        label={t("sla.form.add_holiday")}
                        disabled={busy}
                        onClick={() => set("holidays", [...form.holidays, ""])}
                      />
                    </fieldset>
                  </>
                )}
                <FieldError message={errors.business_hours ?? errors.timezone ?? errors.holidays} />
              </section>

              <section className="flex flex-col gap-3" aria-labelledby="sla-pause-heading">
                <h3 id="sla-pause-heading" className="text-body-sm-medium text-primary">
                  {t("sla.form.pause_states")}
                </h3>
                <p className="text-body-xs-regular text-tertiary">{t("sla.form.pause_hint")}</p>
                {form.pause_states.map((entry, index) =>
                  "state_id" in entry ? (
                    // oxlint-disable-next-line react/no-array-index-key -- editable rows without ids; every input is controlled
                    <div key={index} className="flex items-center gap-2">
                      <span className="text-body-xs-regular text-secondary">
                        {t("sla.form.state_by_id", { id: entry.state_id })}
                      </span>
                      <Button
                        variant="secondary"
                        size="sm"
                        stretch="auto"
                        label={t("sla.form.remove")}
                        onClick={() =>
                          set(
                            "pause_states",
                            form.pause_states.filter((_, i) => i !== index)
                          )
                        }
                      />
                    </div>
                  ) : (
                    // oxlint-disable-next-line react/no-array-index-key -- editable rows without ids; every input is controlled
                    <div key={index} className="flex flex-wrap items-end gap-2" data-testid="sla-pause-row">
                      <InputField
                        id={`sla-pause-name-${index}`}
                        name={`pause-${index}`}
                        size="lg"
                        orientation="vertical"
                        label={t("sla.form.state_name")}
                        value={entry.name}
                        disabled={busy}
                        onChange={(event) => setPause(index, { ...entry, name: event.target.value })}
                      />
                      <SelectField<string>
                        label={t("sla.form.state_group")}
                        size="lg"
                        width="auto"
                        options={[
                          { value: ANY, label: t("sla.form.any_group") },
                          ...GROUPS.map((group) => ({ value: group, label: t(`sla.group.${group}`) })),
                        ]}
                        value={entry.group ?? ANY}
                        onValueChange={(next) =>
                          setPause(
                            index,
                            next && next !== ANY
                              ? { name: entry.name, group: next as TSlaStateGroup }
                              : { name: entry.name }
                          )
                        }
                        disabled={busy}
                      />
                      <Button
                        variant="secondary"
                        size="sm"
                        stretch="auto"
                        label={t("sla.form.remove")}
                        onClick={() =>
                          set(
                            "pause_states",
                            form.pause_states.filter((_, i) => i !== index)
                          )
                        }
                      />
                      <FieldError message={errors[`pause_states[${index}]`]} />
                    </div>
                  )
                )}
                <Button
                  variant="secondary"
                  size="sm"
                  stretch="auto"
                  label={t("sla.form.add_pause_state")}
                  disabled={busy}
                  onClick={() => set("pause_states", [...form.pause_states, { name: "" }])}
                />
                <FieldError message={errors.pause_states} />
              </section>

              <section className="flex flex-col gap-3" aria-labelledby="sla-escalation-heading">
                <h3 id="sla-escalation-heading" className="text-body-sm-medium text-primary">
                  {t("sla.form.escalation")}
                </h3>
                <p className="text-body-xs-regular text-tertiary">{t("sla.form.escalation_hint")}</p>
                <SelectField<string>
                  label={t("sla.form.channel")}
                  size="lg"
                  width="auto"
                  options={[
                    { value: NONE, label: t("sla.form.no_channel") },
                    ...channels,
                    ...(form.escalation.channel_id && !channels.some((c) => c.value === form.escalation.channel_id)
                      ? [{ value: form.escalation.channel_id, label: t("sla.form.current_channel") }]
                      : []),
                  ]}
                  value={form.escalation.channel_id ?? NONE}
                  onValueChange={(next) => setEscalation({ channel_id: next && next !== NONE ? next : null })}
                  disabled={busy}
                />
                <FieldError message={errorsUnder(errors, "escalation.channel_id")} />
                <CheckboxField
                  size="md"
                  label={t("sla.form.notify_assignees")}
                  checked={form.escalation.notify_assignees}
                  disabled={busy}
                  onCheckedChange={(checked) => setEscalation({ notify_assignees: checked })}
                />
                <CheckboxField
                  size="md"
                  label={t("sla.form.on_warning")}
                  checked={form.escalation.on_warning}
                  disabled={busy}
                  onCheckedChange={(checked) => setEscalation({ on_warning: checked })}
                />
                <CheckboxField
                  size="md"
                  label={t("sla.form.on_breach")}
                  checked={form.escalation.on_breach}
                  disabled={busy}
                  onCheckedChange={(checked) => setEscalation({ on_breach: checked })}
                />
                <FieldError message={errors.escalation} />
              </section>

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
            variant="secondary"
            size="md"
            stretch="auto"
            label={t("common.cancel")}
            disabled={busy}
            onClick={onClose}
          />
          <Button
            variant="primary"
            size="md"
            stretch="auto"
            type="submit"
            form="sla-policy-form"
            loading={busy}
            label={t(policy ? "sla.form.save" : "sla.form.create")}
          />
        </DialogActions>
      </DialogContent>
    </Dialog>
  );
});
