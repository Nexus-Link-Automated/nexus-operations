/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SlaServiceError } from "@plane/services";
import { makeClock, makeTimer } from "./test-utils";

const mocks = vi.hoisted(() => ({
  getWorkItemTimers: vi.fn(),
  listTimers: vi.fn(),
}));

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) => (params ? `${key} ${JSON.stringify(params)}` : key),
  }),
}));
vi.mock("./service", () => ({ slaService: mocks }));

// oxlint-disable-next-line import/first -- the modules under test must load after the mocks
import { CustomerRequestSlaBadge } from "./customer-request-sla-badge";
// oxlint-disable-next-line import/first
import { WorkItemSlaPanel } from "./work-item-sla-panel";

describe("WorkItemSlaPanel", () => {
  beforeEach(() => vi.clearAllMocks());

  it("shows each timer's policy, customer and clocks", async () => {
    mocks.getWorkItemTimers.mockResolvedValue([
      makeTimer("t1", {
        status: "warning",
        first_response: makeClock({ status: "warning", remaining_seconds: 600 }),
      }),
    ]);
    render(<WorkItemSlaPanel workspaceSlug="acme" projectId="pr1" issueId="w1" />);
    expect(await screen.findByTestId("work-item-sla")).toBeTruthy();
    expect(mocks.getWorkItemTimers).toHaveBeenCalledWith("acme", "pr1", "w1");
    expect(screen.getByText(/Gold · ACME · Login broken/)).toBeTruthy();
    const first = screen.getByTestId("sla-clock-first_response");
    expect(first.getAttribute("data-status")).toBe("warning");
    expect(first.textContent).toContain('sla.clock.left {"time":"10m"}');
    expect(screen.getByTestId("sla-clock-resolution").textContent).toContain("sla.metric.resolution");
  });

  it("leaves the customer out for members", async () => {
    mocks.getWorkItemTimers.mockResolvedValue([makeTimer("t1", { customer: null, customer_request: null })]);
    render(<WorkItemSlaPanel workspaceSlug="acme" projectId="pr1" issueId="w1" />);
    expect(await screen.findByTestId("work-item-sla")).toBeTruthy();
    expect(screen.queryByText(/ACME/)).toBeNull();
    expect(screen.getByText("Gold")).toBeTruthy();
  });

  it("shows nothing without timers", async () => {
    mocks.getWorkItemTimers.mockResolvedValue([]);
    const { container } = render(<WorkItemSlaPanel workspaceSlug="acme" projectId="pr1" issueId="w1" />);
    await waitFor(() => expect(mocks.getWorkItemTimers).toHaveBeenCalled());
    expect(container.innerHTML).toBe("");
  });

  it("shows nothing when refused (guests)", async () => {
    mocks.getWorkItemTimers.mockRejectedValue(new SlaServiceError(403, { error: "Guests cannot see SLAs." }));
    const { container } = render(<WorkItemSlaPanel workspaceSlug="acme" projectId="pr1" issueId="w1" />);
    await waitFor(() => expect(mocks.getWorkItemTimers).toHaveBeenCalled());
    expect(container.innerHTML).toBe("");
  });

  it("refreshes every minute while a timer is open, and stops after a refusal", async () => {
    vi.useFakeTimers();
    try {
      mocks.getWorkItemTimers
        .mockResolvedValueOnce([makeTimer("t1")])
        .mockRejectedValueOnce(new SlaServiceError(403, {}))
        .mockResolvedValue([makeTimer("t1")]);
      render(<WorkItemSlaPanel workspaceSlug="acme" projectId="pr1" issueId="w1" />);
      await vi.advanceTimersByTimeAsync(0);
      expect(mocks.getWorkItemTimers).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(mocks.getWorkItemTimers).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      expect(mocks.getWorkItemTimers).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops refreshing when nothing is open", async () => {
    vi.useFakeTimers();
    try {
      mocks.getWorkItemTimers.mockResolvedValue([makeTimer("t1", { closed: true, status: "met" })]);
      render(<WorkItemSlaPanel workspaceSlug="acme" projectId="pr1" issueId="w1" />);
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      expect(mocks.getWorkItemTimers).toHaveBeenCalledTimes(1);
      mocks.getWorkItemTimers.mockClear();
      mocks.getWorkItemTimers.mockResolvedValue([]);
      render(<WorkItemSlaPanel workspaceSlug="acme" projectId="pr1" issueId="w2" />);
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      expect(mocks.getWorkItemTimers).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows a paused and a breached clock", async () => {
    mocks.getWorkItemTimers.mockResolvedValue([
      makeTimer("t1", {
        status: "breached",
        paused: true,
        first_response: makeClock({ status: "breached", remaining_seconds: -3900 }),
        resolution: makeClock({ status: "paused", remaining_seconds: 7200 }),
      }),
    ]);
    render(<WorkItemSlaPanel workspaceSlug="acme" projectId="pr1" issueId="w1" />);
    expect((await screen.findByTestId("sla-clock-first_response")).textContent).toContain(
      'sla.clock.overdue {"time":"1h 05m"}'
    );
    expect(screen.getByTestId("sla-clock-resolution").textContent).toContain('sla.clock.paused_left {"time":"2h 00m"}');
  });
});

describe("CustomerRequestSlaBadge", () => {
  beforeEach(() => vi.clearAllMocks());

  it("shows the most urgent clock of a given timer without loading", () => {
    render(
      <CustomerRequestSlaBadge
        timer={makeTimer("t1", {
          first_response: makeClock({ status: "met", stopped_at: "2026-12-10T09:20:00Z" }),
          resolution: makeClock({ status: "breached", remaining_seconds: -60 }),
        })}
      />
    );
    expect(screen.getByTestId("sla-clock-resolution").getAttribute("data-status")).toBe("breached");
    expect(mocks.listTimers).not.toHaveBeenCalled();
  });

  it("loads the request's timer by id", async () => {
    mocks.listTimers.mockResolvedValue({ results: [makeTimer("t1")], nextCursor: null });
    render(<CustomerRequestSlaBadge workspaceSlug="acme" customerRequestId="cr1" />);
    expect(await screen.findByTestId("customer-request-sla")).toBeTruthy();
    expect(mocks.listTimers).toHaveBeenCalledWith("acme", { customer_request_id: "cr1" });
  });

  it("shows nothing for a request without a timer or when refused", async () => {
    mocks.listTimers.mockResolvedValueOnce({ results: [], nextCursor: null });
    const first = render(<CustomerRequestSlaBadge workspaceSlug="acme" customerRequestId="cr1" />);
    await waitFor(() => expect(mocks.listTimers).toHaveBeenCalledTimes(1));
    expect(first.container.innerHTML).toBe("");
    mocks.listTimers.mockRejectedValueOnce(new SlaServiceError(403, {}));
    const second = render(<CustomerRequestSlaBadge workspaceSlug="acme" customerRequestId="cr2" />);
    await waitFor(() => expect(mocks.listTimers).toHaveBeenCalledTimes(2));
    expect(second.container.innerHTML).toBe("");
  });
});
