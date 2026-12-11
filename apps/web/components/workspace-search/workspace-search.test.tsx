/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspaceSearchServiceError } from "@plane/services";
import { WorkspaceSearchStore } from "@/store/workspace-search.store";
import { fakeSearchService, makePage, makeResult } from "./test-utils";

const mocks = vi.hoisted(() => ({
  store: undefined as unknown,
  query: "",
  replace: vi.fn(),
}));

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) => (params ? `${key} ${JSON.stringify(params)}` : key),
  }),
}));
vi.mock("@/hooks/store/use-workspace-search", () => ({ useWorkspaceSearch: () => mocks.store }));
vi.mock("@/hooks/store/use-project", () => ({
  useProject: () => ({ joinedProjectIds: ["p1"], getProjectById: () => ({ id: "p1", name: "App" }) }),
}));
vi.mock("@/hooks/use-app-router", () => ({ useAppRouter: () => ({ replace: mocks.replace, push: vi.fn() }) }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(mocks.query) }));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

// oxlint-disable-next-line import/first -- the modules under test must load after the mocks
import { AskAnswer } from "./ask-box";
// oxlint-disable-next-line import/first
import { WorkspaceSearchRoot } from "./root";

function setup(overrides: Parameters<typeof fakeSearchService>[0] = {}, query = "q=login") {
  mocks.query = query;
  const service = fakeSearchService(overrides);
  mocks.store = new WorkspaceSearchStore({ service });
  render(<WorkspaceSearchRoot workspaceSlug="acme" />);
  return service;
}

describe("WorkspaceSearchRoot", () => {
  beforeEach(() => vi.clearAllMocks());

  it("searches for the query in the URL and shows highlighted results with links", async () => {
    const service = setup({
      search: vi.fn().mockResolvedValue(
        makePage([
          makeResult("1"),
          makeResult("m1", {
            type: "message",
            work_item: undefined,
            project: null,
            url: "/acme/messages/c1?message=m1",
            message: {
              channel_id: "c1",
              channel_name: "general",
              channel_kind: "public",
              parent_id: null,
              sender: { id: "u1", display_name: "Ada" },
              sender_agent: null,
            },
          }),
        ])
      ),
    });

    await waitFor(() => expect(screen.getAllByTestId("workspace-search-result")).toHaveLength(2));
    expect(service.search).toHaveBeenCalledWith("acme", expect.objectContaining({ q: "login", counts: true }));
    const [item, message] = screen.getAllByTestId("workspace-search-result");
    expect(item.getAttribute("href")).toBe("/acme/browse/APP-1/");
    expect(within(item).getByText("login").tagName).toBe("MARK");
    expect(within(item).getByText(/APP-1 · Todo/)).toBeTruthy();
    expect(message.getAttribute("href")).toBe("/acme/messages/c1?message=m1");
    expect(within(message).getByText(/#general · Ada/)).toBeTruthy();
  });

  it("renders snippet text as text, never as markup", async () => {
    setup({
      search: vi
        .fn()
        .mockResolvedValue(
          makePage([makeResult("1", { snippet: [{ text: "<img src=x onerror=alert(1)>", match: true }] })])
        ),
    });
    await waitFor(() => expect(screen.getByText("<img src=x onerror=alert(1)>")).toBeTruthy());
    expect(document.querySelector("img")).toBeNull();
  });

  it("shows the hint before two characters, then the empty state", async () => {
    const service = setup({}, "");
    expect(screen.getByText("workspace_search.hint")).toBeTruthy();
    expect(service.search).not.toHaveBeenCalled();

    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "zebra" } });
    await waitFor(() => expect(service.search).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByText("workspace_search.empty_title")).toBeTruthy());
    expect(mocks.replace).toHaveBeenCalledWith("/acme/search?q=zebra");
  });

  it("switches type tabs, showing counts, and searches again", async () => {
    const service = setup({
      search: vi
        .fn()
        .mockResolvedValue(makePage([makeResult("1")], { counts: { work_item: 1, page: 101, message: 0 } })),
    });
    await waitFor(() => expect(screen.getByRole("tab", { name: /workspace_search.tabs.page/ })).toBeTruthy());
    expect(screen.getByRole("tab", { name: /workspace_search.tabs.page/ }).textContent).toContain("100+");
    fireEvent.click(screen.getByRole("tab", { name: /workspace_search.tabs.page/ }));
    await waitFor(() =>
      expect(service.search).toHaveBeenLastCalledWith("acme", expect.objectContaining({ type: ["page"] }))
    );
    expect(screen.getByRole("tab", { name: /workspace_search.tabs.page/ }).getAttribute("aria-selected")).toBe("true");
  });

  it("explains a failed search and retries", async () => {
    const service = setup({
      search: vi
        .fn()
        .mockRejectedValueOnce(new WorkspaceSearchServiceError(429, { code: "RATE_LIMITED" }))
        .mockResolvedValue(makePage([makeResult("1")])),
    });
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("workspace_search.errors.rate_limited"));
    fireEvent.click(screen.getByText("workspace_search.retry"));
    await waitFor(() => expect(screen.getAllByTestId("workspace-search-result")).toHaveLength(1));
    expect(service.search).toHaveBeenCalledTimes(2);
  });

  it("loads more results", async () => {
    setup({
      search: vi
        .fn()
        .mockResolvedValueOnce(makePage([makeResult("1")], { has_more: true, next_cursor: "20" }))
        .mockResolvedValueOnce(makePage([makeResult("2")])),
    });
    await waitFor(() => expect(screen.getByText("workspace_search.load_more")).toBeTruthy());
    fireEvent.click(screen.getByText("workspace_search.load_more"));
    await waitFor(() => expect(screen.getAllByTestId("workspace-search-result")).toHaveLength(2));
  });
});

describe("Ask the workspace", () => {
  beforeEach(() => vi.clearAllMocks());

  it("is disabled with the reason when no AI provider is set up", async () => {
    setup({
      status: vi.fn().mockResolvedValue({ ask_enabled: false, ask_disabled_reason: "x", mode: "fulltext", types: [] }),
    });
    await waitFor(() => expect(screen.getByTestId("workspace-ask-disabled")).toBeTruthy());
    expect(screen.queryByRole("textbox", { name: "workspace_search.ask.placeholder" })).toBeNull();
  });

  it("asks and shows the answer with clickable citations to its sources", async () => {
    const citation = {
      n: 1,
      type: "page" as const,
      id: "pg1",
      title: "Runbook",
      url: "/acme/projects/p1/pages/pg1",
      web_url: null,
      project: null,
    };
    const service = setup({
      ask: vi
        .fn()
        .mockResolvedValue({ answer: "Restart it [1].", answered: true, citations: [citation], sources: [citation] }),
    });
    const input = await screen.findByRole("textbox", { name: "workspace_search.ask.placeholder" });
    fireEvent.change(input, { target: { value: "How do I restart it?" } });
    fireEvent.click(screen.getByRole("button", { name: "workspace_search.ask.submit" }));

    await waitFor(() => expect(screen.getByTestId("workspace-ask-answer")).toBeTruthy());
    expect(service.ask).toHaveBeenCalledWith("acme", "How do I restart it?", { type: undefined, project: undefined });
    const answer = screen.getByTestId("workspace-ask-answer");
    expect(answer.textContent).toBe("Restart it [1].");
    expect(within(answer).getByRole("link", { name: "[1]" }).getAttribute("href")).toBe("/acme/projects/p1/pages/pg1");
    expect(screen.getByRole("link", { name: "Runbook" })).toBeTruthy();
  });

  it("shows why a question could not be answered", async () => {
    setup({ ask: vi.fn().mockRejectedValue(new WorkspaceSearchServiceError(429, { code: "RATE_LIMITED" })) });
    const input = await screen.findByRole("textbox", { name: "workspace_search.ask.placeholder" });
    fireEvent.change(input, { target: { value: "anything?" } });
    fireEvent.click(screen.getByRole("button", { name: "workspace_search.ask.submit" }));
    await waitFor(() =>
      expect(
        screen.getAllByRole("alert").some((el) => el.textContent === "workspace_search.ask.errors.rate_limited")
      ).toBe(true)
    );
  });
});

describe("AskAnswer", () => {
  it("renders the model's text as text, with only real citations as links", () => {
    render(<AskAnswer answer={"<b>bold</b> [1] [7]"} citations={[]} />);
    const answer = screen.getByTestId("workspace-ask-answer");
    expect(answer.textContent).toBe("<b>bold</b> [1] [7]");
    expect(answer.querySelector("b")).toBeNull();
    expect(within(answer).queryByRole("link")).toBeNull();
  });
});
