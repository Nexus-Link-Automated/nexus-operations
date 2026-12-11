/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { observer } from "mobx-react";
import { useSearchParams } from "next/navigation";
import { Button } from "@makeplane/propel/components/button";
import { CheckboxField } from "@makeplane/propel/components/checkbox-field";
import { Input, InputGroup } from "@makeplane/propel/components/input";
import { SelectField } from "@makeplane/propel/components/select-field";
import { SearchOutline } from "@makeplane/propel/icons";
import { Spinner } from "@plane/blocks/spinner";
import { useTranslation } from "@plane/i18n";
import type { TWorkspaceSearchFilters, TWorkspaceSearchType } from "@plane/types";
import { cn } from "@plane/utils";
// hooks
import { useProject } from "@/hooks/store/use-project";
import { useWorkspaceSearch } from "@/hooks/store/use-workspace-search";
import { useAppRouter } from "@/hooks/use-app-router";
// store
import { WORKSPACE_SEARCH_MAX_LENGTH, WORKSPACE_SEARCH_MIN_LENGTH } from "@/store/workspace-search.store";
// local imports
import { WorkspaceAskBox } from "./ask-box";
import { WorkspaceSearchResultItem } from "./result-item";

/** Typing pauses this long before a search is sent. */
export const WORKSPACE_SEARCH_DEBOUNCE_MS = 300;

const TABS: ("all" | TWorkspaceSearchType)[] = ["all", "work_item", "page", "message"];
const STATE_GROUPS = ["backlog", "unstarted", "started", "completed", "cancelled"] as const;
const PERIODS = { any: 0, week: 7, month: 30, year: 365 } as const;
type TPeriod = keyof typeof PERIODS;
const ANY = "any";

const sinceFor = (period: TPeriod) => {
  const days = PERIODS[period];
  if (!days) return undefined;
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
};

const countLabel = (count: number | undefined) => (count === undefined ? "" : count > 100 ? "100+" : String(count));

type Props = { workspaceSlug: string };

/** The workspace search page: one box, type tabs, filters, highlighted results, and "ask the workspace". */
export const WorkspaceSearchRoot = observer(function WorkspaceSearchRoot({ workspaceSlug }: Props) {
  const { t } = useTranslation();
  const store = useWorkspaceSearch();
  const { joinedProjectIds, getProjectById } = useProject();
  const router = useAppRouter();
  const searchParams = useSearchParams();
  const [text, setText] = useState(() => searchParams.get("q") ?? "");
  const [tab, setTab] = useState<"all" | TWorkspaceSearchType>("all");
  const [project, setProject] = useState<string>(ANY);
  const [stateGroup, setStateGroup] = useState<string>(ANY);
  const [period, setPeriod] = useState<TPeriod>("any");
  const [includeArchived, setIncludeArchived] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const filters: TWorkspaceSearchFilters = useMemo(
    () => ({
      type: tab === "all" ? undefined : [tab],
      project: project === ANY ? undefined : project,
      state_group: stateGroup === ANY ? undefined : [stateGroup],
      since: sinceFor(period),
      include_archived: includeArchived || undefined,
    }),
    [tab, project, stateGroup, period, includeArchived]
  );

  useEffect(() => {
    void store.fetchStatus(workspaceSlug);
  }, [store, workspaceSlug]);

  // A new search for every change of filters; typing waits for a pause.
  useEffect(() => {
    void store.runSearch(workspaceSlug, text, filters);
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- typing is handled by the debounce below
  }, [store, workspaceSlug, filters]);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
      store.clearSearch();
      store.clearAsk();
    },
    [store]
  );

  const onType = (value: string) => {
    setText(value);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      void store.runSearch(workspaceSlug, value, filters);
      const q = value.trim();
      router.replace(q ? `/${workspaceSlug}/search?q=${encodeURIComponent(q)}` : `/${workspaceSlug}/search`);
    }, WORKSPACE_SEARCH_DEBOUNCE_MS);
  };

  const search = store.search?.workspaceSlug === workspaceSlug ? store.search : null;
  const status = store.statusMap[workspaceSlug];
  const tooShort = text.trim().length < WORKSPACE_SEARCH_MIN_LENGTH;

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-4 px-4 py-6">
      <InputGroup size="lg">
        <SearchOutline className="size-4 flex-shrink-0 text-tertiary" aria-hidden />
        <Input
          size="lg"
          type="search"
          name="workspace-search"
          autoComplete="off"
          maxLength={WORKSPACE_SEARCH_MAX_LENGTH}
          placeholder={t("workspace_search.placeholder")}
          aria-label={t("workspace_search.placeholder")}
          value={text}
          onChange={(event) => onType(event.target.value)}
        />
      </InputGroup>

      <div role="tablist" aria-label={t("workspace_search.tabs.label")} className="flex gap-1 border-b border-subtle">
        {TABS.map((name) => {
          const count = name === "all" || !search?.counts ? undefined : search.counts[name];
          return (
            <button
              key={name}
              type="button"
              role="tab"
              aria-selected={tab === name}
              onClick={() => setTab(name)}
              className={cn(
                "-mb-px border-b-2 px-3 py-2 text-body-sm-medium",
                tab === name
                  ? "border-accent-strong text-primary"
                  : "border-transparent text-tertiary hover:text-secondary"
              )}
            >
              {t(`workspace_search.tabs.${name}`)}
              {count !== undefined && (
                <span className="ml-1.5 text-caption-sm-regular text-tertiary">{countLabel(count)}</span>
              )}
            </button>
          );
        })}
      </div>

      <div className="flex flex-wrap items-end gap-3">
        <SelectField<string>
          label={t("workspace_search.filters.project")}
          size="md"
          width="auto"
          options={[
            { value: ANY, label: t("workspace_search.filters.any_project") },
            ...joinedProjectIds.map((id) => ({ value: id, label: getProjectById(id)?.name ?? id })),
          ]}
          value={project}
          onValueChange={(value) => setProject(value ?? ANY)}
        />
        {(tab === "all" || tab === "work_item") && (
          <SelectField<string>
            label={t("workspace_search.filters.state_group")}
            size="md"
            width="auto"
            options={[
              { value: ANY, label: t("workspace_search.filters.any_state") },
              ...STATE_GROUPS.map((group) => ({ value: group, label: t(`workspace_search.state_groups.${group}`) })),
            ]}
            value={stateGroup}
            onValueChange={(value) => setStateGroup(value ?? ANY)}
          />
        )}
        <SelectField<TPeriod>
          label={t("workspace_search.filters.updated")}
          size="md"
          width="auto"
          options={(Object.keys(PERIODS) as TPeriod[]).map((value) => ({
            value,
            label: t(`workspace_search.filters.periods.${value}`),
          }))}
          value={period}
          onValueChange={(value) => setPeriod(value ?? "any")}
        />
        <CheckboxField
          size="md"
          label={t("workspace_search.filters.include_archived")}
          checked={includeArchived}
          onCheckedChange={(checked) => setIncludeArchived(!!checked)}
        />
      </div>

      <WorkspaceAskBox workspaceSlug={workspaceSlug} filters={filters} />

      {status?.mode === "hybrid" && (
        <p className="text-caption-sm-regular text-tertiary">{t("workspace_search.hybrid")}</p>
      )}

      {tooShort ? (
        <p className="py-8 text-center text-body-sm-regular text-tertiary">{t("workspace_search.hint")}</p>
      ) : !search || search.loading ? (
        <div className="flex justify-center py-8" role="status" aria-label={t("workspace_search.loading")}>
          <Spinner />
        </div>
      ) : search.error && search.results.length === 0 ? (
        <div className="flex flex-col items-center gap-2 py-8 text-center">
          <p role="alert" className="text-body-sm-regular text-secondary">
            {t(`workspace_search.errors.${search.error}`)}
          </p>
          <Button
            variant="secondary"
            size="sm"
            stretch="auto"
            label={t("workspace_search.retry")}
            onClick={() => void store.runSearch(workspaceSlug, text, filters)}
          />
        </div>
      ) : search.results.length === 0 ? (
        <div className="flex flex-col items-center gap-1 py-8 text-center">
          <p className="text-body-sm-medium text-primary">{t("workspace_search.empty_title")}</p>
          <p className="text-body-sm-regular text-tertiary">{t("workspace_search.empty", { query: search.query })}</p>
        </div>
      ) : (
        <div className="flex flex-col">
          <ul aria-label={t("workspace_search.results")} className="flex flex-col divide-y divide-subtle">
            {search.results.map((result) => (
              <li key={`${result.type}:${result.id}`}>
                <WorkspaceSearchResultItem result={result} />
              </li>
            ))}
          </ul>
          {search.hasMore && (
            <div className="flex flex-col items-center gap-1 pt-3">
              {search.error && (
                <p role="alert" className="text-caption-md-regular text-secondary">
                  {t(`workspace_search.errors.${search.error}`)}
                </p>
              )}
              <Button
                variant="ghost"
                size="sm"
                stretch="auto"
                loading={search.loadingMore}
                label={t("workspace_search.load_more")}
                onClick={() => void store.loadMore()}
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
});
