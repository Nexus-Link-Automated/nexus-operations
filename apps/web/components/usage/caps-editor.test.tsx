/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CodingJobServiceError } from "@plane/services";
import type { TUsageCap } from "@plane/types";
import { UsageStore } from "@/store/usage.store";

const mocks = vi.hoisted(() => ({ store: undefined as unknown, setToast: vi.fn() }));

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) => (params ? `${key} ${JSON.stringify(params)}` : key),
  }),
}));
vi.mock("@plane/blocks/toast", () => ({ setToast: mocks.setToast }));
vi.mock("@/hooks/store/use-usage", () => ({ useUsage: () => mocks.store }));
vi.mock("@/hooks/store/use-member", () => ({
  useMember: () => ({
    workspace: {
      workspaceMemberIds: ["u1"],
      getWorkspaceMemberDetails: () => ({ member: { id: "u1", display_name: "Mia" } }),
    },
  }),
}));

// oxlint-disable-next-line import/first -- the module under test must load after the mocks
import { UsageCapsEditor } from "./caps-editor";

const cap = (id: string, overrides: Partial<TUsageCap> = {}): TUsageCap => ({
  id,
  scope: "member",
  member: null,
  member_name: "",
  max_tokens: null,
  max_cost_usd: null,
  max_coding_jobs: null,
  created_at: "",
  updated_at: "",
  ...overrides,
});

function setup(caps: TUsageCap[], overrides: Record<string, unknown> = {}) {
  const service = {
    summary: vi.fn(),
    mine: vi.fn(),
    listCaps: vi.fn().mockResolvedValue(caps),
    setCap: vi.fn(async (_slug: string, data: Partial<TUsageCap>) => cap("new", data)),
    removeCap: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
  mocks.store = new UsageStore({ service: service as never });
  render(<UsageCapsEditor workspaceSlug="acme" />);
  return service;
}

describe("UsageCapsEditor", () => {
  beforeEach(() => vi.clearAllMocks());

  it("lists the caps with what each limits, and says when there are none", async () => {
    setup([
      cap("c1", { scope: "workspace", max_cost_usd: 250 }),
      cap("c2", { max_tokens: 2_000_000, max_coding_jobs: 20 }),
      cap("c3", { member: "u1", member_name: "Mia", max_coding_jobs: 50 }),
    ]);
    const rows = await screen.findAllByTestId("usage-cap");
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining("usage.caps.scope.workspace"),
      expect.stringContaining("usage.caps.scope.everyone"),
      expect.stringContaining("Mia"),
    ]);
    expect(rows[0]!.textContent).toContain('"value":"$250.00"');
    expect(rows[1]!.textContent).toContain('"value":"2M"');
  });

  it("shows the empty state", async () => {
    setup([]);
    expect(await screen.findByText("usage.caps.empty")).toBeTruthy();
  });

  it("refuses a cap without any limit or with a bad number, before asking the API", async () => {
    const service = setup([]);
    await screen.findByText("usage.caps.empty");
    await userEvent.click(screen.getByRole("button", { name: "usage.caps.save" }));
    expect(await screen.findByText("usage.caps.need_one")).toBeTruthy();
    await userEvent.type(screen.getByLabelText("usage.caps.max_coding_jobs"), "-3");
    await userEvent.click(screen.getByRole("button", { name: "usage.caps.save" }));
    expect(await screen.findByText("usage.caps.invalid_number")).toBeTruthy();
    expect(service.setCap).not.toHaveBeenCalled();
  });

  it("sets everyone's default cap, with empty limits as no limit", async () => {
    const service = setup([]);
    await screen.findByText("usage.caps.empty");
    await userEvent.type(screen.getByLabelText("usage.caps.max_tokens"), "1,000,000");
    await userEvent.type(screen.getByLabelText("usage.caps.max_cost_usd"), "12.50");
    await userEvent.click(screen.getByRole("button", { name: "usage.caps.save" }));
    await waitFor(() =>
      expect(service.setCap).toHaveBeenCalledWith("acme", {
        scope: "member",
        member: null,
        max_tokens: 1_000_000,
        max_cost_usd: 12.5,
        max_coding_jobs: null,
      })
    );
    expect(mocks.setToast).toHaveBeenCalledWith(expect.objectContaining({ type: "success" }));
  });

  it("starts on the existing default cap's limits, so saving one more limit keeps the others", async () => {
    const service = setup([cap("c2", { max_tokens: 2_000_000, max_coding_jobs: 20 })], {
      setCap: vi.fn(async (_slug: string, data: Partial<TUsageCap>) => cap("c2", data)),
    });
    await screen.findAllByTestId("usage-cap");
    const tokens = screen.getByLabelText("usage.caps.max_tokens") as HTMLInputElement;
    await waitFor(() => expect(tokens.value).toBe("2000000"));
    expect((screen.getByLabelText("usage.caps.max_coding_jobs") as HTMLInputElement).value).toBe("20");
    await userEvent.type(screen.getByLabelText("usage.caps.max_cost_usd"), "40");
    await userEvent.click(screen.getByRole("button", { name: "usage.caps.save" }));
    await waitFor(() =>
      expect(service.setCap).toHaveBeenCalledWith("acme", {
        scope: "member",
        member: null,
        max_tokens: 2_000_000,
        max_cost_usd: 40,
        max_coding_jobs: 20,
      })
    );
  });

  it("edits a listed cap in place, and removes one", async () => {
    // Setting the workspace cap again replaces it (same id), as the API does.
    const service = setup([cap("c1", { scope: "workspace", max_coding_jobs: 10 })], {
      setCap: vi.fn(async (_slug: string, data: Partial<TUsageCap>) => cap("c1", data)),
    });
    await userEvent.click(await screen.findByText("usage.caps.scope.workspace", { selector: "span" }));
    const jobs = screen.getByLabelText("usage.caps.max_coding_jobs") as HTMLInputElement;
    expect(jobs.value).toBe("10");
    await userEvent.clear(jobs);
    await userEvent.type(jobs, "12");
    await userEvent.click(screen.getByRole("button", { name: "usage.caps.save" }));
    await waitFor(() =>
      expect(service.setCap).toHaveBeenCalledWith(
        "acme",
        expect.objectContaining({ scope: "workspace", max_coding_jobs: 12 })
      )
    );
    await userEvent.click(screen.getByRole("button", { name: "usage.caps.remove: usage.caps.scope.workspace" }));
    await waitFor(() => expect(service.removeCap).toHaveBeenCalledWith("acme", "c1"));
  });

  it("shows the API's refusal", async () => {
    setup([], {
      setCap: vi
        .fn()
        .mockRejectedValue(
          new CodingJobServiceError(400, { error: "The request is not valid.", errors: { max_tokens: ["Too big."] } })
        ),
    });
    await screen.findByText("usage.caps.empty");
    await userEvent.type(screen.getByLabelText("usage.caps.max_tokens"), "5");
    await userEvent.click(screen.getByRole("button", { name: "usage.caps.save" }));
    expect(await screen.findByText("Too big.")).toBeTruthy();
    expect(mocks.setToast).toHaveBeenCalledWith(expect.objectContaining({ type: "error" }));
  });
});
