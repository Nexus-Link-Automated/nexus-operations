/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useTranslation } from "@plane/i18n";
import type { TInstanceSearchSettings } from "@plane/types";

/** What the index holds and what this instance's database allows. */
export function SearchIndexStatus({ settings }: { settings: TInstanceSearchSettings }) {
  const { t } = useTranslation();
  return (
    <section className="flex flex-col gap-2" aria-labelledby="search-index-title">
      <h3 id="search-index-title" className="text-body-md-medium text-primary">
        {t("workspace_search.admin.status.title")}
      </h3>
      <ul className="flex flex-col gap-1 text-body-xs-regular text-secondary">
        <li>
          {t("workspace_search.admin.status.documents", {
            work_items: settings.index.work_item,
            comments: settings.index.comment,
            pages: settings.index.page,
          })}
        </li>
        <li>{t("workspace_search.admin.status.text_config", { config: settings.text_config })}</li>
        <li>
          {t("workspace_search.admin.status.trigrams", {
            state: t(settings.trigrams ? "workspace_search.admin.status.on" : "workspace_search.admin.status.off"),
          })}
        </li>
        <li>
          {t("workspace_search.admin.status.ask", {
            state: t(
              settings.ask_enabled ? "workspace_search.admin.status.ask_on" : "workspace_search.admin.status.ask_off"
            ),
          })}
        </li>
      </ul>
    </section>
  );
}
