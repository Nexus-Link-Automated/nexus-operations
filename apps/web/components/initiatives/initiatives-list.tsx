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
import type { TInitiative, TInitiativeState } from "@plane/types";
import { INITIATIVE_STATES } from "@plane/types";
import { renderFormattedDate } from "@plane/utils";
// components
import type { DataTableColumn } from "@/components/common/data-table";
import { DataTable } from "@/components/common/data-table";
import { useWorkspacePlanningAccess } from "@/components/planning/helpers";
import { useMemberName } from "@/components/planning/lead-select";
import { PlanningProgressBar } from "@/components/planning/progress-bar";
// hooks
import { useInitiative } from "@/hooks/store/use-initiative";
// local imports
import { InitiativeFormDialog } from "./initiative-form-dialog";
import { InitiativeStateBadge } from "./state-badge";

const ALL = "__all__";

type Props = {
  workspaceSlug: string;
};

/** "Jan 1 – Mar 31", one side, or "-". */
export const dateRange = (start: string | null, end: string | null) => {
  if (!start && !end) return "-";
  return [start ? renderFormattedDate(start) : "…", end ? renderFormattedDate(end) : "…"].join(" – ");
};

/**
 * Workspace → Initiatives: every initiative with its state, lead, dates and progress (from the state groups of its
 * work items the user can view), filtered by state or name. Members and admins add initiatives; guests read.
 */
export const InitiativesList = observer(function InitiativesList({ workspaceSlug }: Props) {
  const { t } = useTranslation();
  const { canEdit } = useWorkspacePlanningAccess(workspaceSlug);
  const { fetchInitiatives, getWorkspaceInitiatives } = useInitiative();
  const memberName = useMemberName();
  const [search, setSearch] = useState("");
  const [state, setState] = useState<TInitiativeState | typeof ALL>(ALL);
  const [isLoading, setIsLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [isCreating, setIsCreating] = useState(false);

  const load = useCallback(() => {
    setIsLoading(true);
    setLoadFailed(false);
    fetchInitiatives(workspaceSlug)
      .catch(() => setLoadFailed(true))
      .finally(() => setIsLoading(false));
  }, [fetchInitiatives, workspaceSlug]);

  useEffect(() => {
    load();
  }, [load]);

  const all = getWorkspaceInitiatives(workspaceSlug);
  const query = search.trim().toLowerCase();
  const initiatives = (all ?? []).filter(
    (initiative) =>
      (state === ALL || initiative.state === state) && (!query || initiative.name.toLowerCase().includes(query))
  );

  const columns: DataTableColumn<TInitiative>[] = [
    {
      key: "name",
      content: t("planning.columns.name"),
      tdRender: (initiative) => (
        <Link
          href={`/${workspaceSlug}/initiatives/${initiative.id}`}
          className="block max-w-80 truncate text-body-xs-medium text-primary hover:underline"
        >
          {initiative.name}
        </Link>
      ),
    },
    {
      key: "state",
      content: t("initiatives.fields.state"),
      tdRender: (initiative) => <InitiativeStateBadge state={initiative.state} />,
    },
    {
      key: "lead",
      content: t("planning.fields.lead"),
      tdRender: (initiative) => <span className="text-body-xs-regular">{memberName(initiative.lead) || "-"}</span>,
    },
    {
      key: "dates",
      content: t("initiatives.columns.dates"),
      tdRender: (initiative) => (
        <span className="text-body-xs-regular text-secondary">
          {dateRange(initiative.start_date, initiative.end_date)}
        </span>
      ),
    },
    {
      key: "progress",
      content: t("planning.columns.progress"),
      tdRender: (initiative) => <PlanningProgressBar progress={initiative.progress} className="w-40" />,
    },
  ];

  const isEmptyWorkspace = !isLoading && !loadFailed && all?.length === 0;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-56 grow">
          <InputField
            id="initiatives-search"
            name="initiatives-search"
            aria-label={t("initiatives.search_placeholder")}
            size="md"
            orientation="vertical"
            type="search"
            placeholder={t("initiatives.search_placeholder")}
            startIcon={<SearchOutline className="size-4" />}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </div>
        <SelectField<string>
          aria-label={t("initiatives.filter.state")}
          size="md"
          width="auto"
          options={[
            { value: ALL, label: t("initiatives.filter.all_states") },
            ...INITIATIVE_STATES.map((value) => ({ value, label: t(`initiatives.state.${value}`) })),
          ]}
          value={state}
          onValueChange={(value) => setState((value as TInitiativeState) || ALL)}
        />
        {canEdit && (
          <Button
            variant="primary"
            size="md"
            stretch="auto"
            label={t("initiatives.add")}
            onClick={() => setIsCreating(true)}
          />
        )}
      </div>

      {loadFailed && (
        <div role="alert" className="flex items-center gap-3 text-body-xs-regular text-danger-primary">
          {t("initiatives.load_failed")}
          <Button variant="secondary" size="sm" stretch="auto" label={t("planning.retry")} onClick={load} />
        </div>
      )}

      {isEmptyWorkspace ? (
        <EmptyStateDetailed
          assetKey="initiative"
          title={t("initiatives.empty.title")}
          description={t("initiatives.empty.description")}
          actions={
            canEdit
              ? [{ label: t("initiatives.add"), variant: "primary", onClick: () => setIsCreating(true) }]
              : undefined
          }
        />
      ) : (
        <>
          {!loadFailed && all && initiatives.length === 0 && (
            <p className="rounded-lg border border-subtle bg-surface-1 px-4 py-10 text-center text-body-sm-regular text-tertiary">
              {t("planning.no_match")}
            </p>
          )}
          {(initiatives.length > 0 || (isLoading && !all)) && (
            <DataTable<TInitiative>
              columns={columns}
              data={initiatives}
              keyExtractor={(initiative) => initiative.id}
              isLoading={isLoading && !all}
            />
          )}
        </>
      )}

      {isCreating && <InitiativeFormDialog workspaceSlug={workspaceSlug} onClose={() => setIsCreating(false)} />}
    </div>
  );
});
