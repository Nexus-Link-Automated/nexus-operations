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
import { InputField } from "@makeplane/propel/components/input-field";
import { SelectField } from "@makeplane/propel/components/select-field";
import { SearchOutline } from "@makeplane/propel/icons";
import { EmptyStateDetailed } from "@plane/blocks/empty-state";
import { useTranslation } from "@plane/i18n";
import type { TRelease, TReleaseStatus } from "@plane/types";
import { RELEASE_STATUSES } from "@plane/types";
import { renderFormattedDate } from "@plane/utils";
// components
import type { DataTableColumn } from "@/components/common/data-table";
import { DataTable } from "@/components/common/data-table";
import { useWorkspacePlanningAccess } from "@/components/planning/helpers";
import { PlanningProgressBar } from "@/components/planning/progress-bar";
// hooks
import { useRelease } from "@/hooks/store/use-release";
// local imports
import { ReleaseLabelsTagsDialog } from "./labels-tags-dialog";
import { ReleaseFormDialog } from "./release-form-dialog";
import { ReleaseLabelChips, ReleaseStatusBadges } from "./status-badge";

const ALL = "__all__";

type Props = {
  workspaceSlug: string;
};

/**
 * Workspace → Releases: every release with its status, date, version tag, labels and progress (from the state groups
 * of its work items the user can view), filtered by status, label or name. Members and admins add releases and manage
 * the label and tag palette; guests read.
 */
export const ReleasesList = observer(function ReleasesList({ workspaceSlug }: Props) {
  const { t } = useTranslation();
  const { canEdit } = useWorkspacePlanningAccess(workspaceSlug);
  const { fetchReleases, getWorkspaceReleases, labelsMap, tagsMap, fetchLabels, fetchTags } = useRelease();
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<TReleaseStatus | typeof ALL>(ALL);
  const [labelId, setLabelId] = useState<string>(ALL);
  const [isLoading, setIsLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [dialog, setDialog] = useState<"create" | "palette" | null>(null);
  const labels = labelsMap[workspaceSlug];
  const tags = tagsMap[workspaceSlug];

  const load = useCallback(() => {
    setIsLoading(true);
    setLoadFailed(false);
    fetchReleases(workspaceSlug)
      .catch(() => setLoadFailed(true))
      .finally(() => setIsLoading(false));
    fetchLabels(workspaceSlug).catch(() => undefined);
    fetchTags(workspaceSlug).catch(() => undefined);
  }, [fetchReleases, fetchLabels, fetchTags, workspaceSlug]);

  useEffect(() => {
    load();
  }, [load]);

  const all = getWorkspaceReleases(workspaceSlug);
  const query = search.trim().toLowerCase();
  const tagVersion = (tagId: string | null) => (tagId ? tags?.find((tag) => tag.id === tagId)?.version : undefined);
  const releases = (all ?? []).filter(
    (release) =>
      (status === ALL || release.status === status) &&
      (labelId === ALL || release.label_ids.includes(labelId)) &&
      (!query ||
        release.name.toLowerCase().includes(query) ||
        (tagVersion(release.tag) ?? "").toLowerCase().includes(query))
  );

  const columns: DataTableColumn<TRelease>[] = [
    {
      key: "name",
      content: t("planning.columns.name"),
      tdRender: (release) => (
        <div className="flex max-w-80 min-w-0 flex-col gap-0.5">
          <Link
            href={`/${workspaceSlug}/releases/${release.id}`}
            className="truncate text-body-xs-medium text-primary hover:underline"
          >
            {release.name}
          </Link>
          {tagVersion(release.tag) && (
            <span className="truncate text-caption-sm-regular text-tertiary">{tagVersion(release.tag)}</span>
          )}
        </div>
      ),
    },
    {
      key: "status",
      content: t("releases.fields.status"),
      tdRender: (release) => <ReleaseStatusBadges release={release} />,
    },
    {
      key: "release_date",
      content: t("releases.fields.release_date"),
      tdRender: (release) => (
        <span className="text-body-xs-regular text-secondary">
          {release.release_date ? renderFormattedDate(release.release_date) : "-"}
        </span>
      ),
    },
    {
      key: "labels",
      content: t("releases.fields.labels"),
      tdRender: (release) => <ReleaseLabelChips labelIds={release.label_ids} labels={labels} />,
    },
    {
      key: "progress",
      content: t("planning.columns.progress"),
      tdRender: (release) => <PlanningProgressBar progress={release.progress} className="w-40" />,
    },
  ];

  const isEmptyWorkspace = !isLoading && !loadFailed && all?.length === 0;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-56 grow">
          <InputField
            id="releases-search"
            name="releases-search"
            aria-label={t("releases.search_placeholder")}
            size="md"
            orientation="vertical"
            type="search"
            placeholder={t("releases.search_placeholder")}
            startIcon={<SearchOutline className="size-4" />}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </div>
        <SelectField<string>
          aria-label={t("releases.filter.status")}
          size="md"
          width="auto"
          options={[
            { value: ALL, label: t("releases.filter.all_statuses") },
            ...RELEASE_STATUSES.map((value) => ({ value, label: t(`releases.status.${value}`) })),
          ]}
          value={status}
          onValueChange={(value) => setStatus((value as TReleaseStatus) || ALL)}
        />
        {(labels ?? []).length > 0 && (
          <SelectField<string>
            aria-label={t("releases.filter.label")}
            size="md"
            width="auto"
            options={[
              { value: ALL, label: t("releases.filter.all_labels") },
              ...(labels ?? []).map((label) => ({ value: label.id, label: label.name })),
            ]}
            value={labelId}
            onValueChange={(value) => setLabelId(value || ALL)}
          />
        )}
        <Button
          variant="secondary"
          size="md"
          stretch="auto"
          label={t("releases.palette.title")}
          onClick={() => setDialog("palette")}
        />
        {canEdit && (
          <Button
            variant="primary"
            size="md"
            stretch="auto"
            label={t("releases.add")}
            onClick={() => setDialog("create")}
          />
        )}
      </div>

      {loadFailed && (
        <div role="alert" className="flex items-center gap-3 text-body-xs-regular text-danger-primary">
          {t("releases.load_failed")}
          <Button variant="secondary" size="sm" stretch="auto" label={t("planning.retry")} onClick={load} />
        </div>
      )}

      {isEmptyWorkspace ? (
        <EmptyStateDetailed
          assetKey="changelog"
          title={t("releases.empty.title")}
          description={t("releases.empty.description")}
          actions={
            canEdit ? [{ label: t("releases.add"), variant: "primary", onClick: () => setDialog("create") }] : undefined
          }
        />
      ) : (
        <>
          {!loadFailed && all && releases.length === 0 && (
            <p className="rounded-lg border border-subtle bg-surface-1 px-4 py-10 text-center text-body-sm-regular text-tertiary">
              {t("planning.no_match")}
            </p>
          )}
          {(releases.length > 0 || (isLoading && !all)) && (
            <DataTable<TRelease>
              columns={columns}
              data={releases}
              keyExtractor={(release) => release.id}
              isLoading={isLoading && !all}
            />
          )}
        </>
      )}

      {dialog === "create" && <ReleaseFormDialog workspaceSlug={workspaceSlug} onClose={() => setDialog(null)} />}
      {dialog === "palette" && (
        <ReleaseLabelsTagsDialog workspaceSlug={workspaceSlug} canEdit={canEdit} onClose={() => setDialog(null)} />
      )}
    </div>
  );
});
