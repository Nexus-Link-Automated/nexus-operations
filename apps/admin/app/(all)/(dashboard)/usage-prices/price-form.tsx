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
import type { TUsagePrice, TUsagePriceInput } from "@plane/types";

/** "" → null (not set), "3" / "0.75" → a number, anything else → undefined (invalid). */
export const parsePrice = (value: string): number | null | undefined => {
  const trimmed = value.trim();
  if (!trimmed) return null;
  return /^\d+(\.\d{1,6})?$/.test(trimmed) ? Number(trimmed) : undefined;
};

const text = (value: number | null | undefined) => (value === null || value === undefined ? "" : String(value));

type Props = {
  /** The price being changed; absent for a new one. `model` alone pre-fills a new one. */
  price?: Partial<TUsagePrice>;
  isSubmitting: boolean;
  /** Field errors from the API, by field. */
  errors: Record<string, string>;
  onSubmit: (data: TUsagePriceInput) => void;
  onCancel: () => void;
};

/** A model's price per million tokens: input and output are needed for a cost; cached input is optional. */
export function UsagePriceForm({ price, isSubmitting, errors, onSubmit, onCancel }: Props) {
  const { t } = useTranslation();
  const [model, setModel] = useState(price?.model ?? "");
  const [input, setInput] = useState(text(price?.input_per_million));
  const [cached, setCached] = useState(text(price?.cached_input_per_million));
  const [output, setOutput] = useState(text(price?.output_per_million));
  const [invalid, setInvalid] = useState<Record<string, string>>({});
  const shown = { ...errors, ...invalid };

  const submit = () => {
    const values = {
      input_per_million: parsePrice(input),
      cached_input_per_million: parsePrice(cached),
      output_per_million: parsePrice(output),
    };
    const problems: Record<string, string> = {};
    for (const [field, value] of Object.entries(values))
      if (value === undefined) problems[field] = t("usage.prices.invalid");
    if (!model.trim()) problems.model = t("usage.prices.model_hint");
    setInvalid(problems);
    if (Object.keys(problems).length) return;
    onSubmit({
      model: model.trim(),
      input_per_million: values.input_per_million ?? null,
      cached_input_per_million: values.cached_input_per_million ?? null,
      output_per_million: values.output_per_million ?? null,
    });
  };

  const field = (id: string, label: string, value: string, onChange: (value: string) => void, hint?: string) => (
    <InputField
      id={`usage-price-${id}`}
      size="md"
      orientation="vertical"
      label={label}
      placeholder={t("usage.prices.per_million")}
      inputMode="decimal"
      value={value}
      disabled={isSubmitting}
      {...(hint ? { hint } : {})}
      {...(shown[id] ? { error: shown[id] } : {})}
      onChange={(event) => onChange(event.target.value)}
    />
  );

  return (
    <form
      className="grid grid-cols-1 gap-3 rounded-md border border-subtle p-4 sm:grid-cols-2"
      data-testid="usage-price-form"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <InputField
        id="usage-price-model"
        size="md"
        orientation="vertical"
        label={t("usage.prices.model")}
        hint={t("usage.prices.model_hint")}
        value={model}
        autoComplete="off"
        disabled={isSubmitting || !!price?.id}
        {...(shown.model ? { error: shown.model } : {})}
        onChange={(event) => setModel(event.target.value)}
      />
      {field("input_per_million", t("usage.prices.input"), input, setInput)}
      {field(
        "cached_input_per_million",
        t("usage.prices.cached_input"),
        cached,
        setCached,
        t("usage.prices.cached_input_hint")
      )}
      {field("output_per_million", t("usage.prices.output"), output, setOutput)}
      <div className="flex justify-end gap-2 sm:col-span-2">
        <Button variant="secondary" size="md" stretch="auto" label={t("usage.prices.cancel")} onClick={onCancel} />
        <Button
          variant="primary"
          size="md"
          stretch="auto"
          type="submit"
          label={t("usage.prices.save")}
          loading={isSubmitting}
        />
      </div>
    </form>
  );
}
