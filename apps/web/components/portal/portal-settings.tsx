/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useCallback, useEffect, useState } from "react";
import { observer } from "mobx-react";
// plane imports
import { Button } from "@makeplane/propel/components/button";
import { InputField } from "@makeplane/propel/components/input-field";
import { SelectField } from "@makeplane/propel/components/select-field";
import { Switch } from "@makeplane/propel/components/switch";
import { setToast } from "@plane/blocks/toast";
import { useTranslation } from "@plane/i18n";
import { PortalAdminService } from "@plane/services";
import type { TPortalSettings } from "@plane/types";
// hooks
import { useProject } from "@/hooks/store/use-project";
// local imports
import { logoUrlProblem, portalErrorMessage } from "./helpers";

type Props = {
  workspaceSlug: string;
  /** Injected in tests. */
  service?: Pick<PortalAdminService, "settings" | "updateSettings">;
};

const defaultService = new PortalAdminService();
const NONE = "__none__";

/**
 * The workspace's customer portal (admins): on or off, its name and logo, and the project where contacts' new
 * requests become work items. Turning it off signs every contact out.
 */
export const PortalSettingsForm = observer(function PortalSettingsForm(props: Props) {
  const { workspaceSlug, service = defaultService } = props;
  const { t } = useTranslation();
  const { workspaceProjectIds, getProjectById } = useProject();
  const [settings, setSettings] = useState<TPortalSettings | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [displayName, setDisplayName] = useState("");
  const [logoUrl, setLogoUrl] = useState("");
  const [projectId, setProjectId] = useState<string>(NONE);
  const [logoError, setLogoError] = useState<string | null>(null);

  const apply = (data: TPortalSettings) => {
    setSettings(data);
    setDisplayName(data.display_name);
    setLogoUrl(data.logo_url);
    setProjectId(data.intake_project_id ?? NONE);
  };

  const load = useCallback(() => {
    setLoadFailed(false);
    service
      .settings(workspaceSlug)
      .then(apply)
      .catch(() => setLoadFailed(true));
  }, [service, workspaceSlug]);

  useEffect(load, [load]);

  const save = async (data: Parameters<typeof service.updateSettings>[1], success: string) => {
    setBusy(true);
    try {
      apply(await service.updateSettings(workspaceSlug, data));
      setToast({ type: "success", title: t(success) });
    } catch (error) {
      setToast({ type: "error", title: t("portal.settings.toasts.failed"), message: portalErrorMessage(t, error) });
    } finally {
      setBusy(false);
    }
  };

  if (loadFailed)
    return (
      <div role="alert" className="flex items-center gap-3 text-body-xs-regular text-danger-primary">
        {t("portal.settings.load_failed")}
        <Button variant="secondary" size="sm" stretch="auto" label={t("portal.retry")} onClick={load} />
      </div>
    );
  if (!settings)
    return (
      <p role="status" aria-busy="true" className="text-body-xs-regular text-tertiary">
        {t("portal.settings.loading")}
      </p>
    );

  const projects = (workspaceProjectIds ?? [])
    .map((id) => getProjectById(id))
    .filter((project) => !!project && !project.archived_at);

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-start justify-between gap-4">
        <div className="flex flex-col gap-1">
          <span className="text-body-sm-medium text-primary">{t("portal.settings.enable")}</span>
          <span className="text-body-xs-regular text-tertiary">{t("portal.settings.enable_help")}</span>
          {settings.enabled && settings.portal_url && (
            <span className="text-body-xs-regular text-secondary">
              {t("portal.settings.address")}{" "}
              <a
                href={settings.portal_url}
                target="_blank"
                rel="noreferrer"
                className="text-accent-primary hover:underline"
              >
                {settings.portal_url}
              </a>
            </span>
          )}
          {!settings.email_configured && (
            <span role="note" className="text-body-xs-regular text-danger-primary">
              {t("portal.settings.email_off")}
            </span>
          )}
        </div>
        <Switch
          size="sm"
          checked={settings.enabled}
          disabled={busy}
          aria-label={t("portal.settings.enable")}
          onCheckedChange={(enabled) =>
            void save({ enabled }, enabled ? "portal.settings.toasts.enabled" : "portal.settings.toasts.disabled")
          }
        />
      </div>

      <form
        noValidate
        className="flex max-w-xl flex-col gap-4"
        aria-label={t("portal.settings.branding")}
        onSubmit={(event) => {
          event.preventDefault();
          const problem = logoUrlProblem(logoUrl);
          setLogoError(problem);
          if (problem) return;
          void save(
            {
              display_name: displayName.trim(),
              logo_url: logoUrl.trim(),
              intake_project_id: projectId === NONE ? null : projectId,
            },
            "portal.settings.toasts.saved"
          );
        }}
      >
        <InputField
          id="portal-display-name"
          name="display_name"
          size="lg"
          orientation="vertical"
          label={t("portal.settings.fields.display_name")}
          placeholder={t("portal.settings.fields.display_name_placeholder")}
          maxLength={255}
          value={displayName}
          disabled={busy}
          onChange={(event) => setDisplayName(event.target.value)}
        />
        <InputField
          id="portal-logo-url"
          name="logo_url"
          size="lg"
          orientation="vertical"
          type="url"
          label={t("portal.settings.fields.logo_url")}
          placeholder="https://"
          value={logoUrl}
          disabled={busy}
          onChange={(event) => setLogoUrl(event.target.value)}
          {...(logoError ? { error: t(logoError) } : {})}
        />
        <SelectField<string>
          label={t("portal.settings.fields.intake_project")}
          size="lg"
          width="auto"
          options={[
            { value: NONE, label: t("portal.settings.fields.no_project") },
            ...projects.map((project) => ({ value: project!.id, label: project!.name })),
          ]}
          value={projectId}
          disabled={busy}
          onValueChange={(value) => setProjectId(value || NONE)}
        />
        <span className="text-body-xs-regular text-tertiary">{t("portal.settings.fields.intake_project_help")}</span>
        <div>
          <Button
            type="submit"
            variant="primary"
            size="md"
            stretch="auto"
            disabled={busy}
            label={t("portal.settings.save")}
          />
        </div>
      </form>
    </div>
  );
});
