/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SWRConfig } from "swr";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TInstanceSearchSettings } from "@plane/types";
import InstanceSearchPage from "./page";

const service = vi.hoisted(() => ({
  settings: vi.fn(),
  updateSettings: vi.fn(),
  startBackfill: vi.fn(),
  prepareVectors: vi.fn(),
}));
const toast = vi.hoisted(() => vi.fn());

vi.mock("@plane/services", () => ({
  InstanceSearchService: class {
    settings = service.settings;
    updateSettings = service.updateSettings;
    startBackfill = service.startBackfill;
    prepareVectors = service.prepareVectors;
  },
}));
vi.mock("@plane/blocks/toast", () => ({ setToast: toast }));
vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) => (params ? `${key} ${JSON.stringify(params)}` : key),
  }),
}));

const SETTINGS: TInstanceSearchSettings = {
  embeddings: {
    enabled: false,
    base_url: "",
    model: "",
    api_key: "",
    dimensions: null,
    daily_token_limit: 1000000,
  },
  vectors: {
    ready: false,
    reason: "disabled",
    extension: { available: false, installed: false, version: null },
    table_dimensions: null,
    documents: 12,
    embedded_documents: 0,
    tokens_today: 0,
    daily_token_limit: 1000000,
    requests_today: 0,
    failures_today: 0,
    last_error: "",
    last_7_days: [],
  },
  text_config: "english",
  trigrams: true,
  ask_enabled: false,
  index: { work_item: 10, comment: 1, page: 1 },
  backfill: {
    id: "b1",
    status: "done",
    workspace: null,
    rebuild: false,
    progress: { work_item: { total: 10, done: 10 }, comment: { total: 1, done: 1 }, page: { total: 1, done: 1 } },
    error: "",
    created_at: "2026-12-01T10:00:00Z",
    started_at: "2026-12-01T10:00:01Z",
    finished_at: "2026-12-01T10:00:05Z",
    requested_by: "god@example.com",
  },
};

function renderPage() {
  return render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <InstanceSearchPage {...({} as Parameters<typeof InstanceSearchPage>[0])} />
    </SWRConfig>
  );
}

describe("InstanceSearchPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    service.settings.mockResolvedValue(SETTINGS);
  });

  it("shows the index, the last backfill and why embeddings are off", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByTestId("search-backfill")).toBeTruthy());
    expect(
      screen.getByText('workspace_search.admin.status.documents {"work_items":10,"comments":1,"pages":1}')
    ).toBeTruthy();
    expect(screen.getByText(/workspace_search.admin.backfill.progress .*"done":10,"total":10/)).toBeTruthy();
    expect(screen.getByTestId("search-vectors-reason").textContent).toBe(
      "workspace_search.admin.embeddings.reasons.disabled"
    );
  });

  it("says, before embeddings are turned on, that the instance's content goes to the endpoint", async () => {
    renderPage();
    const notice = await screen.findByTestId("search-embeddings-data-notice");
    expect(notice.textContent).toBe("workspace_search.admin.embeddings.data_notice");
    expect(notice.getAttribute("role")).toBe("note");
  });

  it("starts a backfill and says when one is already running", async () => {
    service.startBackfill.mockResolvedValueOnce({}).mockRejectedValueOnce({ code: "BACKFILL_RUNNING" });
    renderPage();
    const start = await screen.findByRole("button", { name: "workspace_search.admin.backfill.start" });
    fireEvent.click(start);
    await waitFor(() => expect(service.startBackfill).toHaveBeenCalledWith(false));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ type: "success" })));
    fireEvent.click(screen.getByRole("button", { name: "workspace_search.admin.backfill.rebuild" }));
    await waitFor(() => expect(service.startBackfill).toHaveBeenLastCalledWith(true));
    await waitFor(() =>
      expect(toast).toHaveBeenLastCalledWith({ type: "error", title: "workspace_search.admin.backfill.running" })
    );
  });

  it("saves the embeddings settings and shows field errors", async () => {
    service.updateSettings
      .mockRejectedValueOnce({
        error: "The settings are not valid.",
        errors: { base_url: ["Enter an http or https URL."] },
      })
      .mockResolvedValueOnce({ ...SETTINGS, embeddings: { ...SETTINGS.embeddings, enabled: true } });
    renderPage();
    const url = await screen.findByLabelText("workspace_search.admin.embeddings.base_url");
    fireEvent.change(url, { target: { value: "ftp://x" } });
    fireEvent.change(screen.getByLabelText("workspace_search.admin.embeddings.model"), { target: { value: "m" } });
    fireEvent.change(screen.getByLabelText("workspace_search.admin.embeddings.dimensions"), { target: { value: "8" } });
    fireEvent.click(screen.getByRole("button", { name: "workspace_search.admin.embeddings.save" }));
    await waitFor(() => expect(screen.getByText("Enter an http or https URL.")).toBeTruthy());
    expect(service.updateSettings).toHaveBeenCalledWith({
      enabled: false,
      base_url: "ftp://x",
      model: "m",
      api_key: "",
      dimensions: 8,
      daily_token_limit: 1000000,
    });
    fireEvent.click(screen.getByRole("button", { name: "workspace_search.admin.embeddings.save" }));
    await waitFor(() => expect(toast).toHaveBeenLastCalledWith(expect.objectContaining({ type: "success" })));
  });

  it("offers to create the vector table when only the table is missing", async () => {
    service.settings.mockResolvedValue({
      ...SETTINGS,
      vectors: {
        ...SETTINGS.vectors,
        reason: "table_missing",
        extension: { available: true, installed: true, version: "0.8.0" },
      },
    });
    service.prepareVectors.mockResolvedValue({ ...SETTINGS, result: "created" });
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "workspace_search.admin.embeddings.prepare" }));
    await waitFor(() => expect(service.prepareVectors).toHaveBeenCalled());
  });

  it("offers a retry when the settings cannot be loaded", async () => {
    service.settings.mockRejectedValueOnce(new Error("offline")).mockResolvedValue(SETTINGS);
    renderPage();
    fireEvent.click(await screen.findByText("workspace_search.admin.retry"));
    await waitFor(() => expect(screen.getByTestId("search-backfill")).toBeTruthy());
  });
});
