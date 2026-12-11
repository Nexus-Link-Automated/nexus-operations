/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { uniqueName, type PlaneApi } from "../support/api";
import { expect, test } from "../support/fixtures";

// Search across the workspace (/:workspace/search, plane.search). The e2e stack has no pgvector and no AI provider,
// so search runs in full-text mode and "Ask" is disabled. A saved work item reaches the index through the Celery
// worker a few seconds later (SEARCH_INDEX_DEBOUNCE_SECONDS), so each test waits for its item to be searchable.
// The waiting is done as the member, so the admin's per-user search limit is left to the page (the stack raises
// the limit, but a refused search is still treated as "not yet").

interface SearchResponse {
  results: { type: "work_item" | "page" | "message"; id: string }[];
  mode: "fulltext" | "hybrid";
}

const searchPath = (api: PlaneApi, q: string) =>
  api.workspacePath(`workspace-search/?${new URLSearchParams({ q, type: "work_item" }).toString()}`);

/** Waits until `id` is found for `q`; a refused (rate limited) search counts as not yet. */
async function untilIndexed(api: PlaneApi, q: string, id: string): Promise<void> {
  await expect
    .poll(
      async () => {
        const response = await api.context.get(searchPath(api, q));
        if (!response.ok()) return [];
        return ((await response.json()) as SearchResponse).results.map((result) => result.id);
      },
      { timeout: 30_000, intervals: [1_000, 2_000] }
    )
    .toContain(id);
}

/** One word no other item holds: letters and digits only, so the full-text parser keeps it whole. */
const uniqueWord = (prefix: string) =>
  uniqueName(prefix)
    .replace(/[^A-Za-z0-9]/g, "")
    .toLowerCase();

test("full-text search finds a new work item, marks the match and opens it", async ({ page, api, apiAs, seed }) => {
  const word = uniqueWord("Quokka");
  const item = await api.createWorkItem(`Checkout ${word} timeout`);
  await untilIndexed(await apiAs("member"), word, item.id);

  await page.goto(`/${seed.workspace.slug}/search`);
  await expect(page.getByText("Type at least 2 characters to search.")).toBeVisible();
  await page.getByRole("searchbox", { name: "Search work items, pages and messages" }).fill(word);
  await expect(page).toHaveURL(new RegExp(`/${seed.workspace.slug}/search/?\\?q=${word}$`));

  const results = page.getByTestId("workspace-search-result");
  await expect(results).toHaveCount(1);
  await expect(results.locator("mark").first()).toHaveText(new RegExp(`^${word}$`, "i"));
  await expect(results).toContainText(`${seed.project.identifier}-${item.sequence_id}`);

  await results.click();
  await expect(page).toHaveURL(
    new RegExp(`/${seed.workspace.slug}/browse/${seed.project.identifier}-${item.sequence_id}/?$`)
  );
});

test("without an AI provider, Ask says why it is off and offers no question box", async ({ page, api, seed }) => {
  const status = await api.get<{ ask_enabled: boolean; mode: string }>(api.workspacePath("workspace-search/status/"));
  expect(status).toMatchObject({ ask_enabled: false, mode: "fulltext" });

  await page.goto(`/${seed.workspace.slug}/search`);
  const ask = page.getByRole("region", { name: "Ask the workspace" });
  await expect(ask.getByTestId("workspace-ask-disabled")).toHaveText(
    "Ask needs an AI provider. An instance admin can set one up in God mode → AI."
  );
  await expect(ask.getByRole("textbox")).toHaveCount(0);
  await expect(ask.getByRole("button", { name: "Ask" })).toHaveCount(0);
});

test("a guest does not find another person's work item", async ({ api, apiAs, pageAs, seed }) => {
  // A new project keeps guest_view_all_features off: its guests see only the work items they created.
  const project = await api.createProject(uniqueName("Search guests"), [
    { id: seed.users.member.id, role: 15 },
    { id: seed.users.guest.id, role: 5 },
  ]);
  const word = uniqueWord("Tapir");
  const item = await api.createWorkItem(`Admin only ${word}`, {}, project.id);
  await untilIndexed(await apiAs("member"), word, item.id);

  const guestApi = await apiAs("guest");
  const found = await guestApi.get<SearchResponse>(searchPath(guestApi, word));
  expect(found.results.map((result) => result.id)).not.toContain(item.id);

  const guest = await pageAs("guest");
  await guest.goto(`/${seed.workspace.slug}/search?q=${word}`);
  await expect(guest.getByText("No results", { exact: true })).toBeVisible();
  await expect(guest.getByTestId("workspace-search-result")).toHaveCount(0);
});
