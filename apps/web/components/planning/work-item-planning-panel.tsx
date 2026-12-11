/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useState } from "react";
import { observer } from "mobx-react";
import Link from "next/link";
// plane imports
import { Icon } from "@makeplane/propel/components/icon";
import { IconButton } from "@makeplane/propel/components/icon-button";
import { SelectField } from "@makeplane/propel/components/select-field";
import { CloseOutline } from "@makeplane/propel/icons";
import { setToast } from "@plane/blocks/toast";
import { useTranslation } from "@plane/i18n";
// hooks
import { useInitiative } from "@/hooks/store/use-initiative";
import { useMilestone } from "@/hooks/store/use-milestone";
import { useRelease } from "@/hooks/store/use-release";
// local imports
import { planningErrorMessage, useProjectPlanningAccess, useWorkspacePlanningAccess } from "./helpers";

const NONE = "__none__";

type Props = {
  workspaceSlug: string;
  projectId: string;
  issueId: string;
  /** The sidebar is read-only (an archived work item, or no edit rights): links are shown without actions. */
  disabled: boolean;
};

type TLinked = { id: string; label: string; href: string };

type TRowProps = {
  title: string;
  testId: string;
  linked: TLinked[] | undefined;
  loadFailed: boolean;
  canEdit: boolean;
  busy: boolean;
  choices: { value: string; label: string }[];
  onAdd: (id: string) => void;
  onRemove: (item: TLinked) => void;
};

/** One kind of link (releases, initiatives): the linked ones, each with ×, and a picker for another. */
function LinkRow(props: TRowProps) {
  const { title, testId, linked, loadFailed, canEdit, busy, choices, onAdd, onRemove } = props;
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-1.5" data-testid={testId}>
      <span className="text-caption-md-medium text-tertiary">{title}</span>
      {loadFailed && <p className="text-caption-md-regular text-danger-primary">{t("planning.panel.load_failed")}</p>}
      {linked && linked.length === 0 && !canEdit && (
        <p className="text-caption-md-regular text-tertiary">{t("planning.panel.none")}</p>
      )}
      {linked && linked.length > 0 && (
        <ul className="flex flex-wrap gap-1">
          {linked.map((item) => (
            <li
              key={item.id}
              className="flex items-center gap-0.5 rounded-sm border border-subtle py-0.5 pr-0.5 pl-1.5 text-caption-md-regular"
            >
              <Link href={item.href} className="max-w-48 truncate text-primary hover:underline">
                {item.label}
              </Link>
              {canEdit && (
                <IconButton
                  variant="ghost"
                  size="sm"
                  icon={<Icon icon={CloseOutline} />}
                  aria-label={t("planning.panel.remove_aria", { name: item.label })}
                  disabled={busy}
                  onClick={() => onRemove(item)}
                />
              )}
            </li>
          ))}
        </ul>
      )}
      {canEdit && linked && choices.length > 0 && (
        <SelectField<string>
          aria-label={t("planning.panel.add_to", { name: title })}
          size="md"
          width="fit"
          disabled={busy}
          options={[{ value: NONE, label: t("planning.panel.add_to", { name: title }) }, ...choices]}
          value={NONE}
          onValueChange={(value) => value && value !== NONE && onAdd(value)}
        />
      )}
    </div>
  );
}

/**
 * The work item's releases, milestone and initiatives, in the detail and peek sidebars. Each opens its page; members
 * and admins add and remove releases and initiatives (workspace role) and pick the milestone (project role; a work
 * item sits in at most one). Guests see the links only.
 */
export const WorkItemPlanningPanel = observer(function WorkItemPlanningPanel(props: Props) {
  const { workspaceSlug, projectId, issueId, disabled } = props;
  const { t } = useTranslation();
  const workspaceAccess = useWorkspacePlanningAccess(workspaceSlug);
  const projectAccess = useProjectPlanningAccess(workspaceSlug, projectId);
  const release = useRelease();
  const milestone = useMilestone();
  const initiative = useInitiative();
  const [failed, setFailed] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const canEditWorkspace = workspaceAccess.canEdit && !disabled;
  const canEditProject = projectAccess.canEdit && !disabled;

  useEffect(() => {
    if (!workspaceAccess.canRead || !issueId) return;
    const fail = (key: string) => () => setFailed((current) => ({ ...current, [key]: true }));
    setFailed({});
    release.fetchWorkItemReleases(workspaceSlug, issueId).catch(fail("releases"));
    initiative.fetchWorkItemInitiatives(workspaceSlug, issueId).catch(fail("initiatives"));
    if (projectAccess.canRead)
      milestone.fetchWorkItemMilestone(workspaceSlug, projectId, issueId).catch(fail("milestone"));
    // The pickers need the full lists; readers do not.
    if (workspaceAccess.canEdit) {
      release.fetchReleases(workspaceSlug).catch(() => undefined);
      initiative.fetchInitiatives(workspaceSlug).catch(() => undefined);
    }
    if (projectAccess.canEdit) milestone.fetchMilestones(workspaceSlug, projectId).catch(() => undefined);
    // The stores' methods are stable arrow functions.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [
    workspaceSlug,
    projectId,
    issueId,
    workspaceAccess.canRead,
    workspaceAccess.canEdit,
    projectAccess.canRead,
    projectAccess.canEdit,
  ]);

  if (!workspaceAccess.canRead) return null;

  const run = async (work: () => Promise<void>, successKey: string, params: Record<string, unknown>) => {
    setBusy(true);
    try {
      await work();
      setToast({ type: "success", title: t(successKey, params) });
    } catch (error) {
      setToast({ type: "error", title: t("planning.panel.failed"), message: planningErrorMessage(t, error) });
    } finally {
      setBusy(false);
    }
  };

  // Releases
  const releaseIds = release.workItemReleasesMap[issueId];
  const linkedReleases = releaseIds?.map((id) => ({
    id,
    label: release.getRelease(id)?.name ?? "",
    href: `/${workspaceSlug}/releases/${id}`,
  }));
  const releaseChoices = (release.getWorkspaceReleases(workspaceSlug) ?? [])
    .filter((candidate) => !releaseIds?.includes(candidate.id) && candidate.status !== "cancelled")
    .map((candidate) => ({ value: candidate.id, label: candidate.name }));

  // Initiatives
  const initiativeIds = initiative.workItemInitiativesMap[issueId];
  const linkedInitiatives = initiativeIds?.map((id) => ({
    id,
    label: initiative.getInitiative(id)?.name ?? "",
    href: `/${workspaceSlug}/initiatives/${id}`,
  }));
  const initiativeChoices = (initiative.getWorkspaceInitiatives(workspaceSlug) ?? [])
    .filter((candidate) => !initiativeIds?.includes(candidate.id))
    .map((candidate) => ({ value: candidate.id, label: candidate.name }));

  // Milestone
  const milestoneId = milestone.workItemMilestoneMap[issueId];
  const current = milestoneId ? milestone.getMilestone(milestoneId) : undefined;
  const milestoneOptions = (milestone.getProjectMilestones(projectId) ?? []).map((candidate) => ({
    value: candidate.id,
    label: candidate.title,
  }));
  if (current && !milestoneOptions.some((option) => option.value === current.id))
    milestoneOptions.push({ value: current.id, label: current.title });

  return (
    <section className="flex flex-col gap-3" aria-label={t("planning.panel.title")}>
      <h5 className="text-body-sm-semibold text-primary">{t("planning.panel.title")}</h5>

      <LinkRow
        title={t("releases.title")}
        testId="work-item-releases"
        linked={linkedReleases}
        loadFailed={!!failed.releases}
        canEdit={canEditWorkspace}
        busy={busy}
        choices={releaseChoices}
        onAdd={(id) =>
          void run(() => release.addWorkItemToRelease(workspaceSlug, issueId, id), "planning.panel.added", {
            name: release.getRelease(id)?.name ?? "",
          })
        }
        onRemove={(item) =>
          void run(() => release.removeWorkItemFromRelease(workspaceSlug, issueId, item.id), "planning.panel.removed", {
            name: item.label,
          })
        }
      />

      {projectAccess.canRead && (
        <div className="flex flex-col gap-1.5" data-testid="work-item-milestone">
          <span className="text-caption-md-medium text-tertiary">{t("project_milestones.single")}</span>
          {failed.milestone && (
            <p className="text-caption-md-regular text-danger-primary">{t("planning.panel.load_failed")}</p>
          )}
          {canEditProject && milestoneId !== undefined ? (
            <SelectField<string>
              aria-label={t("project_milestones.single")}
              size="md"
              width="fit"
              disabled={busy}
              options={[{ value: NONE, label: t("planning.panel.no_milestone") }, ...milestoneOptions]}
              value={milestoneId ?? NONE}
              onValueChange={(value) => {
                const next = !value || value === NONE ? null : value;
                const name = next ? (milestone.getMilestone(next)?.title ?? "") : (current?.title ?? "");
                void run(
                  () => milestone.setWorkItemMilestone(workspaceSlug, projectId, issueId, next),
                  next ? "planning.panel.added" : "planning.panel.removed",
                  { name }
                );
              }}
            />
          ) : current ? (
            <Link
              href={`/${workspaceSlug}/projects/${projectId}/milestones/${current.id}`}
              className="truncate text-caption-md-regular text-primary hover:underline"
            >
              {current.title}
            </Link>
          ) : (
            milestoneId === null && <p className="text-caption-md-regular text-tertiary">{t("planning.panel.none")}</p>
          )}
        </div>
      )}

      <LinkRow
        title={t("initiatives.title")}
        testId="work-item-initiatives"
        linked={linkedInitiatives}
        loadFailed={!!failed.initiatives}
        canEdit={canEditWorkspace}
        busy={busy}
        choices={initiativeChoices}
        onAdd={(id) =>
          void run(() => initiative.addWorkItemToInitiative(workspaceSlug, issueId, id), "planning.panel.added", {
            name: initiative.getInitiative(id)?.name ?? "",
          })
        }
        onRemove={(item) =>
          void run(
            () => initiative.removeWorkItemFromInitiative(workspaceSlug, issueId, item.id),
            "planning.panel.removed",
            { name: item.label }
          )
        }
      />
    </section>
  );
});
