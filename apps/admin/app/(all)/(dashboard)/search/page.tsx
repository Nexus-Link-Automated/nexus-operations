/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import useSWR from "swr";
// plane imports
import { EmptyStateCompact } from "@plane/blocks/empty-state";
import { Skeleton } from "@plane/blocks/skeleton";
import { useTranslation } from "@plane/i18n";
import { InstanceSearchService } from "@plane/services";
import type { TInstanceSearchSettings } from "@plane/types";
// components
import { PageWrapper } from "@/components/common/page-wrapper";
// types
import type { Route } from "./+types/page";
// local imports
import { SearchBackfillSection } from "./backfill-section";
import { SearchEmbeddingsForm } from "./embeddings-form";
import { SearchIndexStatus } from "./index-status";

const searchService = new InstanceSearchService();
export const SEARCH_SETTINGS_KEY = "INSTANCE_SEARCH_SETTINGS";
/** How often the page reads the settings again while a backfill runs. */
const POLL_MS = 5_000;

const backfillRunning = (settings: TInstanceSearchSettings | undefined) =>
  settings?.backfill?.status === "queued" || settings?.backfill?.status === "running";

function InstanceSearchPage(_props: Route.ComponentProps) {
  const { t } = useTranslation();
  const {
    data: settings,
    error,
    mutate,
  } = useSWR(SEARCH_SETTINGS_KEY, () => searchService.settings(), {
    refreshInterval: (latest) => (backfillRunning(latest) ? POLL_MS : 0),
  });

  return (
    <PageWrapper
      header={{ title: t("workspace_search.admin.title"), description: t("workspace_search.admin.description") }}
    >
      {!settings && error ? (
        <EmptyStateCompact
          title={t("workspace_search.admin.load_failed")}
          align="start"
          actions={[{ label: t("workspace_search.admin.retry"), variant: "secondary", onClick: () => void mutate() }]}
        />
      ) : !settings ? (
        <Skeleton className="space-y-4">
          <Skeleton.Item height="64px" width="100%" />
          <Skeleton.Item height="120px" width="100%" />
        </Skeleton>
      ) : (
        <div className="flex flex-col gap-10">
          <SearchIndexStatus settings={settings} />
          <SearchBackfillSection
            backfill={settings.backfill}
            onStart={async (rebuild) => {
              await searchService.startBackfill(rebuild);
              await mutate();
            }}
          />
          <SearchEmbeddingsForm
            // Keyed on the saved values, so the form starts again from them after a save.
            key={JSON.stringify(settings.embeddings)}
            settings={settings}
            onSave={async (data) => {
              const saved = await searchService.updateSettings(data);
              await mutate(saved, { revalidate: false });
            }}
            onPrepare={async () => {
              const prepared = await searchService.prepareVectors();
              await mutate(prepared, { revalidate: false });
            }}
          />
        </div>
      )}
    </PageWrapper>
  );
}

export const meta: Route.MetaFunction = () => [{ title: "Search - God Mode" }];

export default InstanceSearchPage;
