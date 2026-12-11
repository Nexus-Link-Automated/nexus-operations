/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TimeLogServiceError } from "@plane/services";
import { TimeLogStore } from "@/store/time-log.store";
import { fakeTimeLogService, makeLog } from "./test-utils";
import { toISODate } from "./helpers";

const mocks = vi.hoisted(() => ({
  store: undefined as unknown,
  setToast: vi.fn(),
  projectRole: 15 as number | undefined,
  workspaceRole: 15 as number | undefined,
  estimate: undefined as { type: string; estimatePointById: (id: string) => { value: string } } | undefined,
  estimatePoint: null as string | null,
}));

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) => (params ? `${key} ${JSON.stringify(params)}` : key),
  }),
}));
vi.mock("@plane/blocks/toast", () => ({ setToast: mocks.setToast }));
vi.mock("@plane/blocks/dialog", () => ({
  ConfirmDialog: (props: { isOpen: boolean; title: string; handleSubmit: () => void; handleClose: () => void }) =>
    props.isOpen ? (
      <div role="dialog" aria-label={props.title}>
        <button type="button" onClick={props.handleSubmit}>
          confirm
        </button>
        <button type="button" onClick={props.handleClose}>
          close
        </button>
      </div>
    ) : null,
}));
vi.mock("@/hooks/store/use-time-log", () => ({ useTimeLog: () => mocks.store }));
vi.mock("@/hooks/store/use-member", () => ({
  useMember: () => ({ getUserDetails: (id: string) => ({ id, display_name: id === "u1" ? "Dana" : "Sam" }) }),
}));
vi.mock("@/hooks/store/user", () => ({
  useUser: () => ({ data: { id: "u1" } }),
  useUserPermissions: () => ({
    workspaceProjectsPermissions: { acme: { p1: mocks.projectRole } },
    getWorkspaceRoleByWorkspaceSlug: () => mocks.workspaceRole,
  }),
}));
vi.mock("@/hooks/store/use-issue-detail", () => ({
  useIssueDetail: () => ({ issue: { getIssueById: () => ({ id: "w1", estimate_point: mocks.estimatePoint }) } }),
}));
vi.mock("@/hooks/store/estimates", () => ({
  useProjectEstimates: () => ({ currentActiveEstimateIdByProjectId: () => "e1" }),
}));
vi.mock("@/hooks/store/estimates/use-estimate", () => ({ useEstimate: () => mocks.estimate }));

// oxlint-disable-next-line import/first -- the module under test must load after the mocks
import { WorkItemTimePanel } from "./work-item-time-panel";

const mine = makeLog("l1", { logged_by: "u1", duration: 90, logged_on: "2026-12-08", description: "pairing" });
const theirs = makeLog("l2", { logged_by: "u2", duration: 30, logged_on: "2026-12-09" });

function setup(overrides: Parameters<typeof fakeTimeLogService>[0] = {}) {
  const service = fakeTimeLogService({ list: vi.fn().mockResolvedValue([mine, theirs]), ...overrides });
  mocks.store = new TimeLogStore({ service });
  render(<WorkItemTimePanel workspaceSlug="acme" projectId="p1" issueId="w1" />);
  return service;
}

const rows = () => screen.getAllByTestId("work-log");

describe("WorkItemTimePanel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.projectRole = 15;
    mocks.workspaceRole = 15;
    mocks.estimate = undefined;
    mocks.estimatePoint = null;
  });

  it("lists the logs, newest day first, with who logged them and the total", async () => {
    const service = setup();
    await waitFor(() => expect(rows()).toHaveLength(2));
    expect(service.list).toHaveBeenCalledWith("acme", "p1", "w1");
    expect(within(rows()[0]).getByText("30m")).toBeTruthy();
    expect(within(rows()[0]).getByText("Sam")).toBeTruthy();
    expect(within(rows()[1]).getByText("1h 30m")).toBeTruthy();
    expect(within(rows()[1]).getByText("pairing")).toBeTruthy();
    expect(screen.getByTestId("work-item-time-total").textContent).toBe('time_logs.panel.total {"logged":"2h"}');
  });

  it("says when nothing is logged, and shows a load failure with a retry", async () => {
    const service = setup({ list: vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue([]) });
    fireEvent.click(await screen.findByRole("button", { name: "time_logs.retry" }));
    expect(await screen.findByText("time_logs.panel.empty")).toBeTruthy();
    expect(service.list).toHaveBeenCalledTimes(2);
  });

  it("compares the total with a time estimate", async () => {
    mocks.estimatePoint = "pt1";
    mocks.estimate = { type: "time", estimatePointById: () => ({ value: "60" }) };
    setup();
    await waitFor(() => expect(rows()).toHaveLength(2));
    const total = screen.getByTestId("work-item-time-total").textContent ?? "";
    expect(total).toContain('time_logs.panel.total_of_estimate {"logged":"2h","estimate":"1h"}');
    expect(total).toContain('time_logs.panel.over_estimate {"over":"1h"}');
  });

  it("logs time typed as 1h 30m on the chosen day, with a note", async () => {
    const created = makeLog("l3", { logged_by: "u1", duration: 90, logged_on: "2026-12-07", description: "review" });
    const service = setup({ create: vi.fn().mockResolvedValue(created) });
    await waitFor(() => expect(rows()).toHaveLength(2));

    fireEvent.click(screen.getByRole("button", { name: "time_logs.panel.log_time" }));
    const form = screen.getByRole("form", { name: "time_logs.form.create_title" });
    expect((within(form).getByLabelText(/time_logs.form.day/) as HTMLInputElement).value).toBe(toISODate(new Date()));
    fireEvent.change(within(form).getByLabelText(/time_logs.form.duration/), { target: { value: "1h 30m" } });
    fireEvent.change(within(form).getByLabelText(/time_logs.form.day/), { target: { value: "2026-12-07" } });
    fireEvent.change(within(form).getByLabelText(/time_logs.form.note/), { target: { value: " review " } });
    fireEvent.click(within(form).getByRole("button", { name: "time_logs.form.log" }));

    await waitFor(() =>
      expect(service.create).toHaveBeenCalledWith("acme", "p1", "w1", {
        duration: 90,
        logged_on: "2026-12-07",
        description: "review",
      })
    );
    await waitFor(() => expect(rows()).toHaveLength(3));
    expect(screen.queryByRole("form")).toBeNull();
    expect(mocks.setToast).toHaveBeenCalledWith({ type: "success", title: "time_logs.panel.logged" });
  });

  it("refuses a duration it cannot read, and a day in the future, before asking the API", async () => {
    const service = setup();
    await waitFor(() => expect(rows()).toHaveLength(2));
    fireEvent.click(screen.getByRole("button", { name: "time_logs.panel.log_time" }));
    const form = screen.getByRole("form", { name: "time_logs.form.create_title" });
    fireEvent.change(within(form).getByLabelText(/time_logs.form.duration/), { target: { value: "an hour" } });
    fireEvent.change(within(form).getByLabelText(/time_logs.form.day/), { target: { value: "2999-01-01" } });
    fireEvent.click(within(form).getByRole("button", { name: "time_logs.form.log" }));
    expect(await screen.findByText("time_logs.form.duration_invalid")).toBeTruthy();
    expect(screen.getByText("time_logs.form.day_future")).toBeTruthy();
    expect(service.create).not.toHaveBeenCalled();
  });

  it("keeps the form open with the API's reason when the log is refused", async () => {
    setup({
      create: vi
        .fn()
        .mockRejectedValue(new TimeLogServiceError(400, { logged_on: ["logged_on cannot be in the future."] })),
    });
    await waitFor(() => expect(rows()).toHaveLength(2));
    fireEvent.click(screen.getByRole("button", { name: "time_logs.panel.log_time" }));
    const form = screen.getByRole("form", { name: "time_logs.form.create_title" });
    fireEvent.change(within(form).getByLabelText(/time_logs.form.duration/), { target: { value: "15m" } });
    fireEvent.click(within(form).getByRole("button", { name: "time_logs.form.log" }));
    await waitFor(() =>
      expect(mocks.setToast).toHaveBeenCalledWith({
        type: "error",
        title: "time_logs.panel.save_failed",
        message: "logged_on cannot be in the future.",
      })
    );
    expect(screen.getByRole("form", { name: "time_logs.form.create_title" })).toBeTruthy();
  });

  it("lets a member edit and delete their own logs only", async () => {
    const service = setup({
      update: vi.fn().mockResolvedValue({ ...mine, duration: 45 }),
    });
    await waitFor(() => expect(rows()).toHaveLength(2));
    // The other member's log has no actions.
    expect(within(rows()[0]).queryByRole("button")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: 'time_logs.panel.edit_aria {"duration":"1h 30m"}' }));
    const form = screen.getByRole("form", { name: "time_logs.form.edit_title" });
    fireEvent.change(within(form).getByLabelText(/time_logs.form.duration/), { target: { value: "45m" } });
    fireEvent.click(within(form).getByRole("button", { name: "time_logs.form.save" }));
    // Only what changed is sent.
    await waitFor(() => expect(service.update).toHaveBeenCalledWith("acme", "p1", "w1", "l1", { duration: 45 }));

    fireEvent.click(await screen.findByRole("button", { name: 'time_logs.panel.delete_aria {"duration":"45m"}' }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "confirm" }));
    await waitFor(() => expect(service.remove).toHaveBeenCalledWith("acme", "p1", "w1", "l1"));
    await waitFor(() => expect(rows()).toHaveLength(1));
  });

  it("an unchanged edit sends nothing", async () => {
    const service = setup();
    await waitFor(() => expect(rows()).toHaveLength(2));
    fireEvent.click(screen.getByRole("button", { name: 'time_logs.panel.edit_aria {"duration":"1h 30m"}' }));
    fireEvent.click(screen.getByRole("button", { name: "time_logs.form.save" }));
    await waitFor(() => expect(screen.queryByRole("form")).toBeNull());
    expect(service.update).not.toHaveBeenCalled();
  });

  it("lets a project admin change anyone's log", async () => {
    mocks.projectRole = 20;
    setup();
    await waitFor(() => expect(rows()).toHaveLength(2));
    expect(
      within(rows()[0]).getByRole("button", { name: 'time_logs.panel.edit_aria {"duration":"30m"}' })
    ).toBeTruthy();
  });

  it("a workspace admin who is a guest in the project only reads, as the API decides", async () => {
    mocks.projectRole = 5;
    mocks.workspaceRole = 20;
    setup();
    await waitFor(() => expect(rows()).toHaveLength(2));
    expect(screen.queryByRole("button", { name: "time_logs.panel.log_time" })).toBeNull();
    expect(screen.queryByRole("button", { name: /edit_aria/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /delete_aria/ })).toBeNull();
  });
});
