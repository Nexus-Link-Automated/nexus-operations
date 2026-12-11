/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useMemo, useState } from "react";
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
import type { TCustomer, TCustomerPayload, TCustomerPropertyValues } from "@plane/types";
import { CUSTOMER_CONTRACT_STATUSES, CUSTOMER_STAGES } from "@plane/types";
// hooks
import { useCustomer } from "@/hooks/store/use-customer";
// local imports
import {
  changedValues,
  contractStatusLabel,
  customerErrorMessage,
  isValidEmail,
  isValidUrl,
  propertyValueError,
  stageLabel,
  textToHtml,
} from "./helpers";
import { CustomerPropertyValueInput } from "./property-value-input";

/** The API's limit on names and the short text fields. */
export const MAX_CUSTOMER_FIELD_LENGTH = 255;

type Props = {
  workspaceSlug: string;
  /** The customer to edit; left out to add one. */
  customer?: TCustomer;
  onClose: () => void;
  /** Called with the saved customer (and its values saved too). */
  onSaved?: (customer: TCustomer) => void;
};

type TFields = {
  name: string;
  email: string;
  website_url: string;
  domain: string;
  employees: string;
  stage: string;
  contract_status: string;
  revenue: string;
  description: string;
};

const NONE = "__none__";

const fieldsOf = (customer?: TCustomer): TFields => ({
  name: customer?.name ?? "",
  email: customer?.email ?? "",
  website_url: customer?.website_url ?? "",
  domain: customer?.domain ?? "",
  employees: customer?.employees == null ? "" : String(customer.employees),
  stage: customer?.stage ?? "",
  contract_status: customer?.contract_status ?? "",
  revenue: customer?.revenue ?? "",
  description: customer?.description_stripped ?? "",
});

/** The form's field errors as i18n keys, or an empty object when it may be sent. */
export const validateCustomerFields = (fields: TFields): Partial<Record<keyof TFields, string>> => {
  const errors: Partial<Record<keyof TFields, string>> = {};
  if (!fields.name.trim()) errors.name = "customers.form.validation.name_required";
  if (fields.email.trim() && !isValidEmail(fields.email)) errors.email = "customers.form.validation.email_invalid";
  if (fields.website_url.trim() && !isValidUrl(fields.website_url))
    errors.website_url = "customers.form.validation.url_invalid";
  if (fields.employees.trim() && !/^\d+$/.test(fields.employees.trim()))
    errors.employees = "customers.form.validation.employees_invalid";
  return errors;
};

/** What a save sends: every field on create, only the changed ones on edit (empty text clears a field). */
const payloadOf = (fields: TFields, customer?: TCustomer): TCustomerPayload => {
  const next: TCustomerPayload = {
    name: fields.name.trim(),
    email: fields.email.trim() || null,
    website_url: fields.website_url.trim() || null,
    domain: fields.domain.trim() || null,
    employees: fields.employees.trim() ? Number(fields.employees.trim()) : null,
    stage: fields.stage || null,
    contract_status: fields.contract_status || null,
    revenue: fields.revenue.trim() || null,
  };
  const description = fields.description.trim();
  if (!customer) {
    if (description) next.description_html = textToHtml(description);
    return next;
  }
  const changes: TCustomerPayload = {};
  for (const [key, value] of Object.entries(next) as [keyof TCustomerPayload, unknown][]) {
    if ((customer[key as keyof TCustomer] ?? null) !== value) (changes as Record<string, unknown>)[key] = value;
  }
  if (description !== (customer.description_stripped ?? "").trim()) changes.description_html = textToHtml(description);
  return changes;
};

/**
 * Adds a customer or changes one: the core fields (name, contact, industry, size, stage, contract, revenue,
 * description) and the workspace's custom properties. The customer is saved first, then the properties that changed;
 * a refusal of either is shown and keeps the dialog open.
 */
export const CustomerFormDialog = observer(function CustomerFormDialog(props: Props) {
  const { workspaceSlug, customer, onClose, onSaved } = props;
  const { t } = useTranslation();
  const { getProperties, fetchProperties, valuesMap, fetchValues, createCustomer, updateCustomer, setValues } =
    useCustomer();
  const isEdit = !!customer;
  const properties = getProperties(workspaceSlug);
  const activeProperties = useMemo(() => (properties ?? []).filter((property) => property.is_active), [properties]);
  const savedValues: TCustomerPropertyValues = (customer && valuesMap[customer.id]) || {};

  const [fields, setFields] = useState<TFields>(() => fieldsOf(customer));
  const [values, setValuesState] = useState<TCustomerPropertyValues>(() => ({ ...savedValues }));
  const [valuesLoaded, setValuesLoaded] = useState(!customer || !!valuesMap[customer.id]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [isSubmitting, setIsSubmitting] = useState(false);
  // The customer as saved by this dialog, so a retry after a refused property save edits it rather than adding again.
  const [saved, setSaved] = useState<TCustomer | undefined>(customer);

  useEffect(() => {
    if (!properties) fetchProperties(workspaceSlug).catch(() => undefined);
  }, [properties, fetchProperties, workspaceSlug]);

  useEffect(() => {
    if (!customer || valuesLoaded) return;
    fetchValues(workspaceSlug, customer.id)
      .then((loaded) => setValuesState({ ...loaded }))
      .catch(() => undefined)
      .finally(() => setValuesLoaded(true));
  }, [customer, valuesLoaded, fetchValues, workspaceSlug]);

  const setField = (key: keyof TFields, value: string) => setFields((current) => ({ ...current, [key]: value }));

  const handleSubmit = async () => {
    const fieldErrors: Record<string, string> = Object.fromEntries(
      Object.entries(validateCustomerFields(fields)).map(([key, value]) => [key, t(value)])
    );
    for (const property of activeProperties) {
      const problem = propertyValueError(property, values[property.id] ?? []);
      if (problem) fieldErrors[`property:${property.id}`] = t(problem.key, problem.params);
    }
    setErrors(fieldErrors);
    if (Object.keys(fieldErrors).length > 0) return;

    setIsSubmitting(true);
    let current = saved;
    try {
      const payload = payloadOf(fields, current);
      if (!current) current = await createCustomer(workspaceSlug, payload);
      else if (Object.keys(payload).length > 0) current = await updateCustomer(workspaceSlug, current.id, payload);
      setSaved(current);
    } catch (error) {
      setToast({
        type: "error",
        title: t(isEdit ? "customers.toasts.update_failed" : "customers.toasts.create_failed"),
        message: customerErrorMessage(t, error),
      });
      setIsSubmitting(false);
      return;
    }
    const before = (current && valuesMap[current.id]) || (isEdit ? savedValues : {});
    const changes = changedValues(activeProperties, before, values);
    try {
      if (Object.keys(changes).length > 0) await setValues(workspaceSlug, current.id, changes);
    } catch (error) {
      setToast({
        type: "error",
        title: t("customers.toasts.values_failed"),
        message: customerErrorMessage(t, error),
      });
      setIsSubmitting(false);
      return;
    }
    setIsSubmitting(false);
    setToast({ type: "success", title: t(isEdit ? "customers.toasts.updated" : "customers.toasts.created") });
    onSaved?.(current);
    onClose();
  };

  const text = (key: keyof TFields, type = "text", required = false) => (
    <InputField
      id={`customer-${key}`}
      name={key}
      size="lg"
      orientation="vertical"
      type={type}
      label={t(`customers.fields.${key}`)}
      required={required}
      autoComplete="off"
      maxLength={MAX_CUSTOMER_FIELD_LENGTH}
      value={fields[key]}
      disabled={isSubmitting}
      onChange={(event) => setField(key, event.target.value)}
      {...(errors[key] ? { error: errors[key] } : {})}
    />
  );

  const choice = (key: "stage" | "contract_status", choices: readonly string[]) => {
    const label = key === "stage" ? stageLabel : contractStatusLabel;
    // A value from an import that is not one of Plane's stays selectable, so an edit does not drop it.
    const all = fields[key] && !choices.includes(fields[key]) ? [...choices, fields[key]] : choices;
    return (
      <SelectField<string>
        label={t(`customers.fields.${key}`)}
        size="lg"
        width="auto"
        options={[
          { value: NONE, label: t("customers.value.not_set") },
          ...all.map((value) => ({ value, label: label(t, value) })),
        ]}
        value={fields[key] || NONE}
        disabled={isSubmitting}
        onValueChange={(value) => setField(key, !value || value === NONE ? "" : value)}
      />
    );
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
                {customer ? t("customers.form.edit_title", { name: customer.name }) : t("customers.form.create_title")}
              </DialogTitle>
            </DialogHeading>
          </DialogHeader>
          <DialogBody>
            <form
              id="customer-form"
              className="flex flex-col gap-4"
              noValidate
              onSubmit={(event) => {
                event.preventDefault();
                void handleSubmit();
              }}
            >
              {text("name", "text", true)}
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                {text("email", "email")}
                {text("website_url", "url")}
                {text("domain")}
                {text("employees", "number")}
                {choice("stage", CUSTOMER_STAGES)}
                {choice("contract_status", CUSTOMER_CONTRACT_STATUSES)}
                {text("revenue")}
              </div>
              <TextAreaField
                id="customer-description"
                name="description"
                size="lg"
                resize="none"
                autoResize
                maxRows={8}
                label={t("customers.fields.description")}
                value={fields.description}
                disabled={isSubmitting}
                onChange={(event) => setField("description", event.target.value)}
              />
              {activeProperties.length > 0 && (
                <fieldset className="flex flex-col gap-4" aria-label={t("customers.form.custom_properties")}>
                  <legend className="mb-2 text-body-sm-semibold text-primary">
                    {t("customers.form.custom_properties")}
                  </legend>
                  {activeProperties.map((property) => (
                    <CustomerPropertyValueInput
                      key={property.id}
                      workspaceSlug={workspaceSlug}
                      property={property}
                      values={values[property.id] ?? []}
                      disabled={isSubmitting || !valuesLoaded}
                      error={errors[`property:${property.id}`]}
                      onChange={(next) => setValuesState((current) => ({ ...current, [property.id]: next }))}
                    />
                  ))}
                </fieldset>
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
            form="customer-form"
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
                  : "customers.form.create"
            )}
          />
        </DialogActions>
      </DialogContent>
    </Dialog>
  );
});
