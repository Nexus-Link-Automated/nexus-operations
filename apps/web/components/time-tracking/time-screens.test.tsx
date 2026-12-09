/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TimeLogStore } from "@/store/time-log.store";
import { presetRange } from "./helpers";
import { fakeTimeLogService, makeEntry, makeMine, makeReport } from "./test-utils";

const mocks = vi.hoisted(() => ({
  store: undefined as unknown,
  setToast: vi.fn(),
  download: vi.fn(),
  projects: [] as { id: string; name: string; identifier: string; archived_at: string | null }[],
}));

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) => (params ? `${key} ${JSON.stringify(params)}` : key),
  }),
}));
vi.mock("@plane/blocks/toast", () => ({ setToast: mocks.setToast }));
vi.mock("@/hooks/store/use-time-log", () => ({ useTimeLog: () => mocks.store }));
vi.mock("@/hooks/store/use-member", () => ({
  useMember: () => ({ getUserDetails: (id: string) => ({ id, display_name: id === "u1" ? "Dana" : "Sam" }) }),
}));
vi.mock("@/hooks/store/use-project", () => ({
  useProject: () => ({
    joinedProjectIds: mocks.projects.map((project) => project.id),
    getPartialProjectById: (id: string) => mocks.projects.find((project) => project.id === id),
  }),
}));
vi.mock("@/hooks/store/user", () => ({ useUserPermissions: () => ({}) }));
vi.mock("./helpers", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./helpers")>()),
  downloadCsv: mocks.download,
}));

// oxlint-disable-next-line import/first -- the modules under test must load after the mocks
import { MyTime } from "./my-time";
// oxlint-disable-next-line import/first
import { ProjectTimeReport } from "./project-time-report";

const week = presetRange("this_week");

describe("MyTime", () => {
  beforeEach(() => vi.clearAllMocks());

  it("groups my time by day with day totals and the range total", async () => {
    const service = fakeTimeLogService({
      mine: vi.fn().mockResolvedValue(
        makeMine({
          ...week,
          total_duration: 150,
          entry_count: 3,
          results: [
            makeEntry("a", { logged_on: week.date_to, duration: 60 }),
            makeEntry("b", { logged_on: week.date_from, duration: 30, description: "standup" }),
            makeEntry("c", { logged_on: week.date_to, duration: 60 }),
          ],
        })
      ),
    });
    mocks.store = new TimeLogStore({ service });
    render(
      <MemoryRouter>
        <MyTime workspaceSlug="acme" />
      </MemoryRouter>
    );
    expect(await screen.findByTestId("my-time-total")).toHaveProperty("textContent", "2h 30m");
    expect(service.mine).toHaveBeenCalledWith("acme", week);
    const days = screen.getAllByTestId("my-time-day");
    expect(days.map((day) => day.getAttribute("aria-label"))).toEqual([week.date_to, week.date_from]);
    expect(within(days[0]).getByText("2h")).toBeTruthy();
    expect(within(days[1]).getByText("standup")).toBeTruthy();
    const link = within(days[1]).getByRole("link");
    expect(link.getAttribute("href")).toContain("/acme/browse/NX-7");
  });

  it("says when there is no time, and offers a retry on failure", async () => {
    const service = fakeTimeLogService({
      mine: vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(makeMine(week)),
    });
    mocks.store = new TimeLogStore({ service });
    render(
      <MemoryRouter>
        <MyTime workspaceSlug="acme" />
      </MemoryRouter>
    );
    fireEvent.click(await screen.findByRole("button", { name: "time_logs.retry" }));
    expect(await screen.findByText("time_logs.my_time.empty")).toBeTruthy();
  });

  it("warns when only the newest entries are shown", async () => {
    mocks.store = new TimeLogStore({
      service: fakeTimeLogService({
        mine: vi
          .fn()
          .mockResolvedValue(
            makeMine({
              ...week,
              truncated: true,
              entry_count: 9000,
              results: [makeEntry("a", { logged_on: week.date_to })],
            })
          ),
      }),
    });
    render(
      <MemoryRouter>
        <MyTime workspaceSlug="acme" />
      </MemoryRouter>
    );
    expect(await screen.findByText('time_logs.my_time.truncated {"shown":1,"total":9000}')).toBeTruthy();
  });
});

describe("ProjectTimeReport", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.projects = [
      { id: "p1", name: "Nexus", identifier: "NX", archived_at: null },
      { id: "p2", name: "Ops", identifier: "OPS", archived_at: null },
      { id: "p3", name: "Old", identifier: "OLD", archived_at: "2026-01-01" },
    ];
  });

  const report = makeReport({
    ...week,
    total_duration: 120,
    entry_count: 3,
    by_member: [
      { member_id: "u1", duration: 90, entry_count: 2 },
      { member_id: null, duration: 30, entry_count: 1 },
    ],
    by_work_item: [
      {
        work_item: { id: "w1", name: "Checkout", sequence_id: 7, project_id: "p2", project_identifier: "OPS" },
        duration: 120,
        entry_count: 3,
        members: [
          { member_id: "u1", duration: 90 },
          { member_id: null, duration: 30 },
        ],
      },
    ],
  });

  it("shows the totals by member and by work item for the chosen project", async () => {
    const service = fakeTimeLogService({ report: vi.fn().mockResolvedValue(report) });
    mocks.store = new TimeLogStore({ service });
    render(
      <MemoryRouter>
        <ProjectTimeReport workspaceSlug="acme" initialProjectId="p2" />
      </MemoryRouter>
    );
    await waitFor(() => expect(screen.getAllByTestId("report-member")).toHaveLength(2));
    expect(service.report).toHaveBeenCalledWith("acme", "p2", { ...week, include_entries: false });
    const [dana, former] = screen.getAllByTestId("report-member");
    expect(within(dana).getByText("Dana")).toBeTruthy();
    expect(within(dana).getByText("1h 30m")).toBeTruthy();
    expect(within(dana).getByText("75%")).toBeTruthy();
    expect(within(former).getByText("time_logs.unknown_member")).toBeTruthy();
    const item = screen.getByTestId("report-work-item");
    expect(within(item).getByText("Dana 1h 30m, time_logs.unknown_member 30m")).toBeTruthy();
    expect(screen.getByTestId("project-time-total").textContent).toBe(
      'time_logs.report.total {"logged":"2h","count":3}'
    );
  });

  it("exports every entry as CSV", async () => {
    const service = fakeTimeLogService({
      report: vi
        .fn()
        .mockResolvedValueOnce(report)
        .mockResolvedValueOnce({
          ...report,
          entries: [makeEntry("e1", { logged_by: "u1", duration: 90, logged_on: week.date_from })],
          truncated: false,
        }),
    });
    mocks.store = new TimeLogStore({ service });
    render(
      <MemoryRouter>
        <ProjectTimeReport workspaceSlug="acme" initialProjectId="p1" />
      </MemoryRouter>
    );
    const exportButton = await screen.findByRole("button", { name: "time_logs.report.export" });
    await waitFor(() => expect(exportButton.hasAttribute("disabled")).toBe(false));
    fireEvent.click(exportButton);
    await waitFor(() => expect(mocks.download).toHaveBeenCalled());
    expect(service.report).toHaveBeenLastCalledWith("acme", "p1", { ...week, include_entries: true });
    const [fileName, csv] = mocks.download.mock.calls[0];
    expect(fileName).toBe(`time-nx-${week.date_from}-to-${week.date_to}.csv`);
    expect(csv).toContain(`${week.date_from},Dana,NX-7,Checkout,90,1.50,`);
  });

  it("asks to join a project when the user has none", () => {
    mocks.projects = [];
    mocks.store = new TimeLogStore({ service: fakeTimeLogService() });
    render(
      <MemoryRouter>
        <ProjectTimeReport workspaceSlug="acme" />
      </MemoryRouter>
    );
    expect(screen.getByText("time_logs.report.no_projects")).toBeTruthy();
  });

  it("an empty period disables the export", async () => {
    mocks.store = new TimeLogStore({
      service: fakeTimeLogService({ report: vi.fn().mockResolvedValue(makeReport(week)) }),
    });
    render(
      <MemoryRouter>
        <ProjectTimeReport workspaceSlug="acme" />
      </MemoryRouter>
    );
    expect(await screen.findByText("time_logs.report.empty")).toBeTruthy();
    expect(screen.getByRole("button", { name: "time_logs.report.export" }).hasAttribute("disabled")).toBe(true);
  });
});
