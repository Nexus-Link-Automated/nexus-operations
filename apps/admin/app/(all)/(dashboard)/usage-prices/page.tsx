/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useState } from "react";
import useSWR from "swr";
// plane imports
import { Badge } from "@makeplane/propel/components/badge";
import { Button } from "@makeplane/propel/components/button";
import { IconButton } from "@makeplane/propel/components/icon-button";
import { DeleteOutline, EditOutline, PlusCircleOutline } from "@makeplane/propel/icons";
import { ConfirmDialog } from "@plane/blocks/dialog";
import { EmptyStateCompact } from "@plane/blocks/empty-state";
import { Skeleton } from "@plane/blocks/skeleton";
import { setToast } from "@plane/blocks/toast";
import { useTranslation } from "@plane/i18n";
import { CodingJobServiceError, UsagePriceService } from "@plane/services";
import type { TUsagePrice, TUsagePriceInput } from "@plane/types";
// components
import { PageWrapper } from "@/components/common/page-wrapper";
// types
import type { Route } from "./+types/page";
// local imports
import { UsagePriceForm } from "./price-form";

const priceService = new UsagePriceService();
const PRICES_KEY = "INSTANCE_USAGE_PRICES";

const money = (value: number | null) => (value === null ? "–" : `$${value}`);

/** The form state: closed, or open for a new price (maybe pre-filled with a model) or an existing one. */
type TForm = { open: false } | { open: true; key: number; price?: Partial<TUsagePrice> };

const fieldErrors = (error: unknown): Record<string, string> => {
  if (!(error instanceof CodingJobServiceError)) return {};
  return Object.fromEntries(
    Object.entries(error.fieldErrors).map(([field, messages]) => [field, String(messages?.[0] ?? "")])
  );
};

/**
 * God mode → Usage prices: what each model costs per million tokens, for the estimated cost of coding jobs and agent
 * turns. Starts empty on purpose (no guessed prices); models agents have reported are listed so the admin can price
 * them, and pricing a model also prices its usage that had no cost yet.
 */
function UsagePricesPage(_props: Route.ComponentProps) {
  const { t } = useTranslation();
  const { data, error, isLoading, mutate } = useSWR(PRICES_KEY, () => priceService.list());
  const [form, setForm] = useState<TForm>({ open: false });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [deleting, setDeleting] = useState<TUsagePrice | undefined>();

  const open = (price?: Partial<TUsagePrice>) => {
    setErrors({});
    setForm({ open: true, key: Date.now(), ...(price ? { price } : {}) });
  };

  const save = async (values: TUsagePriceInput) => {
    if (!form.open) return;
    setIsSubmitting(true);
    try {
      if (form.price?.id) {
        const { model: _model, ...changes } = values;
        await priceService.update(form.price.id, changes);
      } else {
        await priceService.create(values);
      }
      setToast({ type: "success", title: t("usage.prices.saved") });
      setForm({ open: false });
      void mutate();
    } catch (caught) {
      setErrors(fieldErrors(caught));
      setToast({ type: "error", title: t("usage.prices.save_failed") });
    } finally {
      setIsSubmitting(false);
    }
  };

  const remove = async () => {
    if (!deleting) return;
    setIsSubmitting(true);
    try {
      await priceService.remove(deleting.id);
      setToast({ type: "success", title: t("usage.prices.deleted") });
      setDeleting(undefined);
      void mutate();
    } catch {
      setToast({ type: "error", title: t("usage.prices.delete_failed") });
    } finally {
      setIsSubmitting(false);
    }
  };

  const unpricedModels = (data?.models_seen ?? []).filter((model) => !model.has_price);

  return (
    <PageWrapper
      header={{
        title: t("usage.prices.title"),
        description: t("usage.prices.description"),
        actions: (
          <Button
            variant="primary"
            size="md"
            stretch="auto"
            icon={<PlusCircleOutline />}
            label={t("usage.prices.add")}
            onClick={() => open()}
          />
        ),
      }}
    >
      <div className="flex flex-col gap-6">
        {form.open && (
          <UsagePriceForm
            key={form.key}
            {...(form.price ? { price: form.price } : {})}
            isSubmitting={isSubmitting}
            errors={errors}
            onSubmit={(values) => void save(values)}
            onCancel={() => setForm({ open: false })}
          />
        )}
        {isLoading && !data ? (
          <Skeleton className="space-y-4">
            <Skeleton.Item height="48px" width="100%" />
          </Skeleton>
        ) : error && !data ? (
          <EmptyStateCompact
            title={t("usage.prices.load_failed")}
            align="start"
            actions={[{ label: t("agents.errors.retry"), variant: "secondary", onClick: () => void mutate() }]}
          />
        ) : !data?.results.length ? (
          <p className="text-body-xs-regular text-tertiary">{t("usage.prices.empty")}</p>
        ) : (
          <ul className="flex flex-col divide-y divide-subtle rounded-md border border-subtle">
            {data.results.map((price) => (
              <li
                key={price.id}
                className="flex items-center justify-between gap-4 px-4 py-3"
                data-testid="usage-price"
              >
                <div className="flex min-w-0 flex-col gap-1">
                  <code className="text-body-sm-medium text-primary">{price.model}</code>
                  <span className="text-caption-md-regular text-tertiary">
                    {t("usage.prices.input")} {money(price.input_per_million)} · {t("usage.prices.cached_input")}{" "}
                    {money(price.cached_input_per_million)} · {t("usage.prices.output")}{" "}
                    {money(price.output_per_million)} {t("usage.prices.per_million")}
                  </span>
                </div>
                <div className="flex flex-shrink-0 items-center gap-1">
                  <IconButton
                    variant="ghost"
                    size="md"
                    icon={<EditOutline />}
                    aria-label={`${t("usage.prices.edit")}: ${price.model}`}
                    onClick={() => open(price)}
                  />
                  <IconButton
                    variant="ghost"
                    size="md"
                    icon={<DeleteOutline />}
                    aria-label={`${t("usage.prices.delete")}: ${price.model}`}
                    onClick={() => setDeleting(price)}
                  />
                </div>
              </li>
            ))}
          </ul>
        )}
        {unpricedModels.length > 0 && (
          <section className="flex flex-col gap-2" aria-labelledby="usage-models-seen">
            <h3 id="usage-models-seen" className="text-body-sm-medium text-primary">
              {t("usage.prices.seen_title")}
            </h3>
            <p className="text-caption-md-regular text-tertiary">{t("usage.prices.seen_description")}</p>
            <ul className="flex flex-col gap-2">
              {unpricedModels.map((model) => (
                <li
                  key={model.model}
                  className="flex items-center justify-between gap-3"
                  data-testid="usage-model-seen"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <code className="truncate text-body-xs-medium text-primary">{model.model}</code>
                    {model.unpriced > 0 && (
                      <Badge
                        size="sm"
                        variant="warning"
                        label={t("usage.prices.seen_unpriced", { count: model.unpriced })}
                      />
                    )}
                  </span>
                  <Button
                    variant="secondary"
                    size="sm"
                    stretch="auto"
                    label={t("usage.prices.set_price")}
                    aria-label={`${t("usage.prices.set_price")}: ${model.model}`}
                    onClick={() => open({ model: model.model })}
                  />
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
      <ConfirmDialog
        isOpen={!!deleting}
        handleClose={() => setDeleting(undefined)}
        handleSubmit={() => void remove()}
        isSubmitting={isSubmitting}
        title={t("usage.prices.delete_title")}
        content={t("usage.prices.delete_description", { model: deleting?.model ?? "" })}
        primaryButtonText={{ default: t("usage.prices.delete"), loading: t("usage.prices.delete") }}
        secondaryButtonText={t("usage.prices.cancel")}
      />
    </PageWrapper>
  );
}

export const meta: Route.MetaFunction = () => [{ title: "Usage prices - God Mode" }];

export default UsagePricesPage;
