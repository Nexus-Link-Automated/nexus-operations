/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useCallback, useEffect, useState } from "react";
import { observer } from "mobx-react";
import Link from "next/link";
// plane imports
import { Button } from "@makeplane/propel/components/button";
import { Icon } from "@makeplane/propel/components/icon";
import { IconButton } from "@makeplane/propel/components/icon-button";
import { SelectField } from "@makeplane/propel/components/select-field";
import { CloseOutline } from "@makeplane/propel/icons";
import { setToast } from "@plane/blocks/toast";
import { useTranslation } from "@plane/i18n";
// components
import { planningErrorMessage } from "@/components/planning/helpers";
// hooks
import { useInitiative } from "@/hooks/store/use-initiative";
import { useProject } from "@/hooks/store/use-project";

type Props = {
  workspaceSlug: string;
  initiativeId: string;
  canEdit: boolean;
};

const NONE = "__none__";

/**
 * The projects rolled up under an initiative (those the user can see): each opens the project's work items. Members
 * and admins add one of the projects they have joined, and remove a project.
 */
export const InitiativeProjects = observer(function InitiativeProjects(props: Props) {
  const { workspaceSlug, initiativeId, canEdit } = props;
  const { t } = useTranslation();
  const { projectsMap, fetchProjects, addProjects, removeProjects } = useInitiative();
  const { joinedProjectIds, getPartialProjectById } = useProject();
  const [loadFailed, setLoadFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const projects = projectsMap[initiativeId];

  const load = useCallback(() => {
    setLoadFailed(false);
    fetchProjects(workspaceSlug, initiativeId).catch(() => setLoadFailed(true));
  }, [fetchProjects, workspaceSlug, initiativeId]);

  useEffect(() => {
    load();
  }, [load]);

  const linked = new Set((projects ?? []).map((project) => project.id));
  const choices = joinedProjectIds
    .filter((id) => !linked.has(id))
    .map((id) => getPartialProjectById(id))
    .filter((project): project is NonNullable<typeof project> => !!project);

  const run = async (work: () => Promise<void>, successKey: string, failureKey: string) => {
    setBusy(true);
    try {
      await work();
      setToast({ type: "success", title: t(successKey) });
    } catch (error) {
      setToast({ type: "error", title: t(failureKey), message: planningErrorMessage(t, error) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="flex flex-col gap-3" aria-label={t("initiatives.projects.title")}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-body-md-semibold text-primary">
          {t("initiatives.projects.title")}
          {projects ? ` (${projects.length})` : ""}
        </h3>
        {canEdit && choices.length > 0 && (
          <SelectField<string>
            aria-label={t("initiatives.projects.add")}
            size="md"
            width="fit"
            disabled={busy}
            options={[
              { value: NONE, label: t("initiatives.projects.add") },
              ...choices.map((project) => ({ value: project.id, label: project.name })),
            ]}
            value={NONE}
            onValueChange={(value) => {
              if (!value || value === NONE) return;
              void run(
                () => addProjects(workspaceSlug, initiativeId, [value]),
                "initiatives.projects.toasts.added",
                "initiatives.projects.toasts.add_failed"
              );
            }}
          />
        )}
      </div>
      {loadFailed && (
        <div role="alert" className="flex items-center gap-3 text-body-xs-regular text-danger-primary">
          {t("initiatives.projects.load_failed")}
          <Button variant="secondary" size="sm" stretch="auto" label={t("planning.retry")} onClick={load} />
        </div>
      )}
      {projects && projects.length === 0 && (
        <p className="text-body-sm-regular text-tertiary">{t("initiatives.projects.empty")}</p>
      )}
      {projects && projects.length > 0 && (
        <ul className="flex flex-col divide-y divide-subtle rounded-lg border border-subtle">
          {projects.map((project) => (
            <li
              key={project.id}
              data-testid="initiative-project"
              className="flex items-center justify-between gap-2 px-3 py-2"
            >
              <Link
                href={`/${workspaceSlug}/projects/${project.id}/issues`}
                className="flex min-w-0 items-center gap-2 text-body-xs-medium text-primary hover:underline"
              >
                <span className="shrink-0 text-tertiary">{project.identifier}</span>
                <span className="truncate">{project.name}</span>
              </Link>
              {canEdit && (
                <IconButton
                  variant="ghost"
                  size="sm"
                  icon={<Icon icon={CloseOutline} />}
                  aria-label={t("initiatives.projects.remove_aria", { name: project.name })}
                  disabled={busy}
                  onClick={() =>
                    void run(
                      () => removeProjects(workspaceSlug, initiativeId, [project.id]),
                      "initiatives.projects.toasts.removed",
                      "initiatives.projects.toasts.remove_failed"
                    )
                  }
                />
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
});
