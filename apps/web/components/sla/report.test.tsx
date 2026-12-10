/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SlaServiceError } from "@plane/services";
import type { TSlaReport } from "@plane/types";
import { makeTimer } from "./test-utils";

const mocks = vi.hoisted(() => ({
  getReport: vi.fn(),
  listTimers: vi.fn(),
  exportUrl: vi.fn(
    (slug: string, query: Record<string, string>) => `/export/${slug}?from=${query.from}&to=${query.to}`
  ),
}));

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) => (params ? `${key} ${JSON.stringify(params)}` : key),
  }),
}));
vi.mock("./service", () => ({ slaService: mocks }));

// oxlint-disable-next-line import/first -- the module under test must load after the mocks
import { SlaReport } from "./report";

const counts = { total: 2, open: 0, met: 1, breached: 1, first_response_breached: 1, resolution_breached: 0 };
const REPORT: TSlaReport = {
  from: "2026-09-11",
  to: "2026-12-10",
  open_by_status: { running: 3, warning: 1, paused: 2, breached: 4 },
  totals: { ...counts, breach_rate: 0.5 },
  by_policy: [{ ...counts, breach_rate: 0.5, policy_id: "p1", policy_name: "Gold" }],
  by_customer: [{ ...counts, breach_rate: 1, customer_id: "c1", customer_name: "Globex" }],
  by_month: [{ ...counts, breach_rate: 0.5, month: "2026-12" }],
};

describe("SlaReport", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getReport.mockResolvedValue(REPORT);
    mocks.listTimers.mockResolvedValue({ results: [makeTimer("t1")], nextCursor: null });
  });

  it("shows open timers by status, the breach rate and the tables", async () => {
    render(<SlaReport workspaceSlug="acme" />);
    const open = await screen.findByTestId("sla-open-by-status");
    expect(within(open).getByText("4")).toBeTruthy();
    expect(screen.getByTestId("sla-breach-rate").textContent).toBe("50%");
    expect(within(screen.getByTestId("sla-by-policy")).getByText("Gold")).toBeTruthy();
    expect(within(screen.getByTestId("sla-by-customer")).getByText("100%")).toBeTruthy();
    expect(within(screen.getByTestId("sla-by-month")).getByText("2026-12")).toBeTruthy();
    expect(mocks.getReport).toHaveBeenCalledWith("acme", expect.objectContaining({ from: expect.any(String) }));
  });

  it("lists the open timers and links the CSV export for the period", async () => {
    render(<SlaReport workspaceSlug="acme" />);
    expect(await screen.findByTestId("sla-report-timer")).toBeTruthy();
    expect(mocks.listTimers).toHaveBeenCalledWith("acme", { status: "open", cursor: null });
    const link = screen.getByTestId("sla-export");
    expect(link.getAttribute("href")).toMatch(/^\/export\/acme\?from=\d{4}-\d{2}-\d{2}&to=\d{4}-\d{2}-\d{2}$/);
  });

  it("says why it could not load", async () => {
    mocks.getReport.mockRejectedValue(new SlaServiceError(403, { error: "no" }));
    render(<SlaReport workspaceSlug="acme" />);
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("sla.errors.forbidden"));
  });
});
