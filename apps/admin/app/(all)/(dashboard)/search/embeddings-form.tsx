/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useState } from "react";
import { Button } from "@makeplane/propel/components/button";
import { InputField } from "@makeplane/propel/components/input-field";
import { SwitchField } from "@makeplane/propel/components/switch-field";
import { setToast } from "@plane/blocks/toast";
import { useTranslation } from "@plane/i18n";
import type { TInstanceSearchEmbeddingsUpdate, TInstanceSearchSettings } from "@plane/types";

type Props = {
  settings: TInstanceSearchSettings;
  onSave: (data: TInstanceSearchEmbeddingsUpdate) => Promise<void>;
  onPrepare: () => Promise<void>;
};

const wholeNumber = (value: string) => (/^\d+$/.test(value.trim()) ? Number(value.trim()) : null);

/** The optional embeddings endpoint, and whether embeddings are in use. */
export function SearchEmbeddingsForm({ settings, onSave, onPrepare }: Props) {
  const { t } = useTranslation();
  const saved = settings.embeddings;
  const vectors = settings.vectors;
  const [enabled, setEnabled] = useState(saved.enabled);
  const [baseUrl, setBaseUrl] = useState(saved.base_url);
  const [model, setModel] = useState(saved.model);
  const [apiKey, setApiKey] = useState(saved.api_key);
  const [dimensions, setDimensions] = useState(saved.dimensions ? String(saved.dimensions) : "");
  const [dailyLimit, setDailyLimit] = useState(String(saved.daily_token_limit));
  const [saving, setSaving] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [errors, setErrors] = useState<Record<string, string[]>>({});

  const dims = wholeNumber(dimensions);
  const limit = wholeNumber(dailyLimit);
  const invalid = (dimensions.trim() !== "" && !dims) || limit === null;

  const save = async () => {
    setSaving(true);
    setErrors({});
    try {
      await onSave({
        enabled,
        base_url: baseUrl.trim(),
        model: model.trim(),
        api_key: apiKey,
        ...(dims ? { dimensions: dims } : {}),
        daily_token_limit: limit ?? undefined,
      });
      setToast({ type: "success", title: t("workspace_search.admin.embeddings.saved") });
    } catch (error) {
      const body = (error as { errors?: Record<string, string[]>; error?: string } | undefined) ?? {};
      setErrors(body.errors ?? {});
      setToast({
        type: "error",
        title: t("workspace_search.admin.embeddings.save_failed"),
        message: typeof body.error === "string" ? body.error : undefined,
      });
    } finally {
      setSaving(false);
    }
  };

  const prepare = async () => {
    setPreparing(true);
    try {
      await onPrepare();
      setToast({ type: "success", title: t("workspace_search.admin.embeddings.prepared") });
    } catch (error) {
      const message = (error as { error?: string } | undefined)?.error;
      setToast({ type: "error", title: t("workspace_search.admin.embeddings.prepare_failed"), message });
    } finally {
      setPreparing(false);
    }
  };

  const reason = vectors.ready ? "ready" : vectors.reason || "disabled";
  const fieldError = (name: string) => errors[name]?.join(" ");

  return (
    <section className="flex flex-col gap-4" aria-labelledby="search-embeddings-title">
      <div className="flex flex-col gap-1">
        <h3 id="search-embeddings-title" className="text-body-md-medium text-primary">
          {t("workspace_search.admin.embeddings.title")}
        </h3>
        <p className="text-body-xs-regular text-secondary">{t("workspace_search.admin.embeddings.description")}</p>
      </div>
      {/* Turning this on sends the instance's content to a third party: say so before the switch, not after. */}
      <p
        role="note"
        data-testid="search-embeddings-data-notice"
        className="max-w-3xl rounded-md border border-warning-subtle bg-warning-subtle px-3 py-2 text-body-xs-medium text-warning-primary"
      >
        {t("workspace_search.admin.embeddings.data_notice")}
      </p>
      <p data-testid="search-vectors-reason" className="text-body-xs-regular text-secondary">
        {t(`workspace_search.admin.embeddings.reasons.${reason}`)}
      </p>
      {vectors.extension.installed && (
        <p className="text-body-xs-regular text-tertiary">
          {t("workspace_search.admin.embeddings.usage", {
            embedded: vectors.embedded_documents,
            documents: vectors.documents,
            tokens: vectors.tokens_today,
            limit: vectors.daily_token_limit,
          })}
        </p>
      )}
      {vectors.last_error && (
        <p className="text-body-xs-regular text-danger-primary">
          {t("workspace_search.admin.embeddings.last_error", { error: vectors.last_error })}
        </p>
      )}
      <SwitchField
        name="embeddings_enabled"
        size="lg"
        switchSize="md"
        label={t("workspace_search.admin.embeddings.enabled")}
        checked={enabled}
        onCheckedChange={setEnabled}
      />
      <div className="grid max-w-3xl grid-cols-1 gap-4 lg:grid-cols-2">
        <InputField
          id="search-embeddings-base-url"
          name="base_url"
          size="lg"
          orientation="vertical"
          label={t("workspace_search.admin.embeddings.base_url")}
          description={t("workspace_search.admin.embeddings.base_url_hint")}
          error={fieldError("base_url")}
          placeholder="https://api.openai.com/v1"
          value={baseUrl}
          onChange={(event) => setBaseUrl(event.target.value)}
        />
        <InputField
          id="search-embeddings-model"
          name="model"
          size="lg"
          orientation="vertical"
          label={t("workspace_search.admin.embeddings.model")}
          placeholder="text-embedding-3-small"
          value={model}
          onChange={(event) => setModel(event.target.value)}
        />
        <InputField
          id="search-embeddings-api-key"
          name="api_key"
          type="password"
          size="lg"
          orientation="vertical"
          autoComplete="off"
          label={t("workspace_search.admin.embeddings.api_key")}
          description={t("workspace_search.admin.embeddings.api_key_hint")}
          value={apiKey}
          onChange={(event) => setApiKey(event.target.value)}
        />
        <InputField
          id="search-embeddings-dimensions"
          name="dimensions"
          size="lg"
          orientation="vertical"
          inputMode="numeric"
          label={t("workspace_search.admin.embeddings.dimensions")}
          description={t("workspace_search.admin.embeddings.dimensions_hint")}
          error={fieldError("dimensions")}
          placeholder="1536"
          value={dimensions}
          onChange={(event) => setDimensions(event.target.value)}
        />
        <InputField
          id="search-embeddings-daily-limit"
          name="daily_token_limit"
          size="lg"
          orientation="vertical"
          inputMode="numeric"
          label={t("workspace_search.admin.embeddings.daily_token_limit")}
          description={t("workspace_search.admin.embeddings.daily_token_limit_hint")}
          error={fieldError("daily_token_limit")}
          value={dailyLimit}
          onChange={(event) => setDailyLimit(event.target.value)}
        />
      </div>
      <div className="flex gap-2">
        <Button
          variant="primary"
          size="md"
          stretch="auto"
          disabled={invalid || saving}
          loading={saving}
          label={saving ? t("workspace_search.admin.embeddings.saving") : t("workspace_search.admin.embeddings.save")}
          onClick={() => void save()}
        />
        {reason === "table_missing" && (
          <Button
            variant="secondary"
            size="md"
            stretch="auto"
            loading={preparing}
            label={t("workspace_search.admin.embeddings.prepare")}
            onClick={() => void prepare()}
          />
        )}
      </div>
    </section>
  );
}
