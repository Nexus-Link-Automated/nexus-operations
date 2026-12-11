/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PlanningServiceError } from "@plane/services";
import { fakeReleaseService, makeChangelog } from "@/components/planning/test-utils";
import { ReleaseStore } from "@/store/release.store";

const mocks = vi.hoisted(() => ({ store: undefined as unknown, setToast: vi.fn() }));

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) => (params ? `${key} ${JSON.stringify(params)}` : key),
  }),
}));
vi.mock("@plane/blocks/toast", () => ({ setToast: mocks.setToast }));
vi.mock("@/hooks/store/use-release", () => ({ useRelease: () => mocks.store }));
vi.mock("@/hooks/store/use-workspace", () => ({ useWorkspace: () => ({ getWorkspaceBySlug: () => ({ id: "ws" }) }) }));
vi.mock("@/services/workspace.service", () => ({
  WorkspaceService: class {
    searchEntity() {
      return Promise.resolve({});
    }
  },
}));
vi.mock("@/components/editor/rich-text", () => ({
  RichTextEditor: (props: { initialValue: string }) => <div data-testid="changelog">{props.initialValue}</div>,
}));

// oxlint-disable-next-line import/first -- the module under test must load after the mocks
import { ReleaseChangelog } from "./release-changelog";

const draft = { description_html: "<h3>Completed</h3>", saved: true, work_item_count: 2 };

function setup(html: string, overrides: Parameters<typeof fakeReleaseService>[0] = {}, canEdit = true) {
  const service = fakeReleaseService({
    getChangelog: vi
      .fn()
      .mockResolvedValueOnce(makeChangelog("r1", html))
      .mockResolvedValue(makeChangelog("r1", "<h3>Completed</h3>")),
    generateChangelog: vi.fn().mockResolvedValue(draft),
    ...overrides,
  });
  mocks.store = new ReleaseStore({ service });
  render(<ReleaseChangelog workspaceSlug="acme" releaseId="r1" canEdit={canEdit} />);
  return service;
}

describe("ReleaseChangelog", () => {
  beforeEach(() => vi.clearAllMocks());

  it("generates an empty changelog from the work items straight away", async () => {
    const service = setup("<p></p>");
    expect(await screen.findByText("releases.changelog.empty")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "releases.changelog.generate" }));

    await waitFor(() => expect(service.generateChangelog).toHaveBeenCalledWith("acme", "r1", true));
    expect((await screen.findByTestId("changelog")).textContent).toBe("<h3>Completed</h3>");
    expect(mocks.setToast).toHaveBeenCalledWith({ type: "success", title: 'releases.changelog.generated {"count":2}' });
  });

  it("asks before replacing a written changelog", async () => {
    const service = setup("<p>Hand written</p>");
    expect((await screen.findByTestId("changelog")).textContent).toBe("<p>Hand written</p>");

    fireEvent.click(screen.getByRole("button", { name: "releases.changelog.generate" }));
    expect(await screen.findByText("releases.changelog.replace_dialog.title")).toBeTruthy();
    expect(service.generateChangelog).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "releases.changelog.replace_dialog.confirm" }));
    await waitFor(() => expect(service.generateChangelog).toHaveBeenCalledWith("acme", "r1", true));
  });

  it("explains that a release without work items has nothing to draft from", async () => {
    setup("<p></p>", {
      generateChangelog: vi
        .fn()
        .mockRejectedValue(new PlanningServiceError(400, { error: "No.", code: "NO_WORK_ITEMS" })),
    });
    await screen.findByText("releases.changelog.empty");
    fireEvent.click(screen.getByRole("button", { name: "releases.changelog.generate" }));
    await waitFor(() =>
      expect(mocks.setToast).toHaveBeenCalledWith({
        type: "error",
        title: "releases.changelog.generate_failed",
        message: "planning.errors.NO_WORK_ITEMS",
      })
    );
  });

  it("shows guests the changelog without Edit or Generate", async () => {
    setup("<p>Notes</p>", {}, false);
    await screen.findByTestId("changelog");
    expect(screen.queryByRole("button", { name: "releases.changelog.generate" })).toBeNull();
    expect(screen.queryByRole("button", { name: "planning.rich_text.edit" })).toBeNull();
  });
});
