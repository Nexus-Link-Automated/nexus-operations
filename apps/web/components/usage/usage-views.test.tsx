/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CodingJobServiceError } from "@plane/services";
import { UsageStore } from "@/store/usage.store";
import { group, metrics, myUsage, summary } from "./test-utils";

const mocks = vi.hoisted(() => ({ store: undefined as unknown }));

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) => (params ? `${key} ${JSON.stringify(params)}` : key),
  }),
}));
vi.mock("@plane/blocks/toast", () => ({ setToast: vi.fn() }));
// The chart library draws nothing measurable in jsdom; the test checks what it is given.
vi.mock("@plane/blocks/charts/bar-chart", () => ({
  BarChart: ({ data }: { data: { name: string; tokens: number }[] }) => (
    <ol data-testid="bar-chart">
      {data.map((bar) => (
        <li key={bar.name}>{`${bar.name}: ${bar.tokens}`}</li>
      ))}
    </ol>
  ),
}));
vi.mock("@/hooks/store/use-usage", () => ({ useUsage: () => mocks.store }));
vi.mock("@/hooks/store/use-member", () => ({
  useMember: () => ({ workspace: { workspaceMemberIds: [], getWorkspaceMemberDetails: () => null } }),
}));

// oxlint-disable-next-line import/first -- the modules under test must load after the mocks
import { CodingJobUsage } from "./job-usage";
// oxlint-disable-next-line import/first
import { MyUsage } from "./my-usage";
// oxlint-disable-next-line import/first
import { WorkspaceUsage } from "./workspace-usage";

const service = (overrides: Record<string, unknown> = {}) => ({
  summary: vi.fn(),
  mine: vi.fn(),
  listCaps: vi.fn().mockResolvedValue([]),
  setCap: vi.fn(),
  removeCap: vi.fn(),
  ...overrides,
});

describe("WorkspaceUsage", () => {
  beforeEach(() => vi.clearAllMocks());

  it("shows tokens by month, the totals and a row per member with costs or a dash", async () => {
    const summaryFn = vi.fn((_slug: string, query: { group_by?: string }) =>
      Promise.resolve(
        query.group_by === "month"
          ? summary({
              group_by: "month",
              from: "2026-07",
              totals: metrics({ runs: 3 }),
              results: [group("2026-11", "2026-11", { tokens: 1200 }), group("2026-12", "2026-12", { tokens: 300 })],
            })
          : summary({
              totals: metrics({ runs: 3, coding_jobs: 2, agent_turns: 1, tokens: 1500, untracked_runs: 1 }),
              results: [
                { ...group("u1", "Mia", { runs: 2, tokens: 1500, cost_usd: 0.42 }), is_bot: false },
                { ...group("b1", "builder-bot", { runs: 1, untracked_runs: 1 }), is_bot: true },
              ],
            })
      )
    );
    mocks.store = new UsageStore({ service: service({ summary: summaryFn }) as never });
    render(<WorkspaceUsage workspaceSlug="acme" />);

    expect(await screen.findByText("Nov 2026: 1200")).toBeTruthy();
    // The six months, those without usage at 0.
    expect(within(screen.getByTestId("bar-chart")).getAllByRole("listitem")).toHaveLength(6);
    expect(screen.getByText("Oct 2026: 0")).toBeTruthy();
    const rows = await screen.findAllByTestId("usage-row");
    expect(rows).toHaveLength(2);
    expect(within(rows[0]!).getByText("Mia")).toBeTruthy();
    expect(within(rows[0]!).getByText("$0.42")).toBeTruthy();
    expect(within(rows[0]!).getByText("1.5k")).toBeTruthy();
    // The bot is badged, has no cost, and its tokens were not reported.
    expect(within(rows[1]!).getByText("usage.bot")).toBeTruthy();
    expect(within(rows[1]!).getByText("–")).toBeTruthy();
    expect(within(rows[1]!).getByText("usage.not_reported")).toBeTruthy();
    expect(screen.getByTestId("usage-notes").textContent).toContain("usage.notes.untracked");
    expect(summaryFn).toHaveBeenCalledWith("acme", expect.objectContaining({ group_by: "month" }));
    expect(summaryFn).toHaveBeenCalledWith("acme", expect.objectContaining({ group_by: "member" }));
  });

  it("asks for the workspace's months, not UTC's", async () => {
    // 04:00 UTC on 1 December: still November in the workspace's Los Angeles.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(Date.UTC(2026, 11, 1, 4)));
    try {
      const summaryFn = vi.fn().mockResolvedValue(summary());
      mocks.store = new UsageStore({ service: service({ summary: summaryFn }) as never });
      render(<WorkspaceUsage workspaceSlug="acme" timeZone="America/Los_Angeles" />);
      await waitFor(() =>
        expect(summaryFn).toHaveBeenCalledWith("acme", expect.objectContaining({ group_by: "member", from: "2026-11" }))
      );
      expect(summaryFn).toHaveBeenCalledWith("acme", expect.objectContaining({ group_by: "month", from: "2026-06" }));
    } finally {
      vi.useRealTimers();
    }
  });

  it("says when there is no usage, and when it cannot load", async () => {
    mocks.store = new UsageStore({ service: service({ summary: vi.fn().mockResolvedValue(summary()) }) as never });
    const { unmount } = render(<WorkspaceUsage workspaceSlug="acme" />);
    expect((await screen.findAllByText("usage.empty")).length).toBeGreaterThan(0);
    expect(screen.queryByTestId("bar-chart")).toBeNull();
    unmount();

    mocks.store = new UsageStore({
      service: service({ summary: vi.fn().mockRejectedValue(new CodingJobServiceError(403, {})) }) as never,
    });
    render(<WorkspaceUsage workspaceSlug="acme" />);
    expect(await screen.findByText("usage.load_failed")).toBeTruthy();
  });
});

describe("MyUsage", () => {
  it("shows each cap that applies with how much is used, and the months", async () => {
    const mine = myUsage({
      totals: metrics({ runs: 1, tokens: 900 }),
      results: [group("2026-12", "2026-12", { runs: 1, tokens: 900, cost_usd: null })],
      caps: [
        {
          scope: "member",
          cap_id: "c1",
          member: null,
          measure: "tokens",
          limit: 1000,
          used: 900,
          reached: false,
          resets_at: "2027-01-01T00:00:00+00:00",
          timezone: "UTC",
        },
        {
          scope: "workspace",
          cap_id: "c2",
          member: null,
          measure: "coding_jobs",
          limit: 5,
          used: 5,
          reached: true,
          resets_at: "2027-01-01T00:00:00+00:00",
          timezone: "UTC",
        },
      ],
    });
    mocks.store = new UsageStore({ service: service({ mine: vi.fn().mockResolvedValue(mine) }) as never });
    render(<MyUsage workspaceSlug="acme" />);
    const meters = await screen.findAllByTestId("usage-cap-meter");
    expect(meters).toHaveLength(2);
    expect(within(meters[0]!).getByRole("meter").getAttribute("aria-valuenow")).toBe("90");
    expect(within(meters[1]!).getByText(/usage\.my\.reached/)).toBeTruthy();
    expect(within(meters[1]!).getByText(/"used":"5","limit":"5"/)).toBeTruthy();
    expect(screen.getByText("Dec 2026: 900")).toBeTruthy();
  });

  it("says no caps apply and that nothing was used", async () => {
    mocks.store = new UsageStore({ service: service({ mine: vi.fn().mockResolvedValue(myUsage()) }) as never });
    render(<MyUsage workspaceSlug="acme" />);
    expect(await screen.findByText("usage.my.no_caps")).toBeTruthy();
    expect(screen.getByText("usage.empty")).toBeTruthy();
  });
});

describe("CodingJobUsage", () => {
  const props = { workspaceSlug: "acme", projectId: "p1", issueId: "w1", jobId: "j1", finishedAt: "2026-12-01" };
  const record = {
    job: "j1",
    tracked: true as const,
    tokens_reported: true,
    tokens: 12_300,
    cost_usd: 0.5,
    duration_ms: 190_000,
    model: "gpt-test",
  };

  it("shows the tokens, cost and time a job used", async () => {
    const jobUsage = vi.fn().mockResolvedValue(record);
    render(<CodingJobUsage {...props} service={{ jobUsage } as never} />);
    const line = await screen.findByTestId("coding-job-usage");
    expect(line.textContent).toContain('"tokens":"12.3k","cost":"$0.50","duration":"3m 10s"');
    expect(jobUsage).toHaveBeenCalledWith("acme", "p1", "w1", "j1");
  });

  it("says the agent reported no tokens, and shows the time", async () => {
    const jobUsage = vi.fn().mockResolvedValue({ ...record, tokens_reported: false, cost_usd: null });
    render(<CodingJobUsage {...props} service={{ jobUsage } as never} />);
    expect((await screen.findByTestId("coding-job-usage")).textContent).toContain("usage.job.not_reported");
  });

  it("shows nothing for an untracked job or when the API refuses", async () => {
    const untracked = vi.fn().mockResolvedValue({ job: "j1", tracked: false });
    const { unmount } = render(<CodingJobUsage {...props} service={{ jobUsage: untracked } as never} />);
    await waitFor(() => expect(untracked).toHaveBeenCalled());
    expect(screen.queryByTestId("coding-job-usage")).toBeNull();
    unmount();
    const refused = vi.fn().mockRejectedValue(new CodingJobServiceError(403, { error: "no" }));
    render(<CodingJobUsage {...props} service={{ jobUsage: refused } as never} />);
    await waitFor(() => expect(refused).toHaveBeenCalled());
    expect(screen.queryByTestId("coding-job-usage")).toBeNull();
  });
});
