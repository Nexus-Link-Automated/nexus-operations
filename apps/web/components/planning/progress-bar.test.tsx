/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { progress } from "./test-utils";

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) => (params ? `${key} ${JSON.stringify(params)}` : key),
  }),
}));

// oxlint-disable-next-line import/first -- the module under test must load after the mocks
import { PlanningProgressBar } from "./progress-bar";

describe("PlanningProgressBar", () => {
  it("shows the share done and one segment per state group present", () => {
    const { container } = render(<PlanningProgressBar progress={progress({ completed: 2, started: 1, backlog: 1 })} />);
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("50");
    expect(screen.getByText('planning.progress.summary {"percent":50,"done":2,"total":4}')).toBeTruthy();
    const segments = [...container.querySelectorAll("[data-group]")].map((node) => node.getAttribute("data-group"));
    expect(segments).toEqual(["completed", "started", "backlog"]);
    expect((container.querySelector('[data-group="completed"]') as HTMLElement).style.width).toBe("50%");
  });

  it("says when there are no work items", () => {
    const { container } = render(<PlanningProgressBar progress={progress()} />);
    expect(screen.getByText("planning.progress.empty")).toBeTruthy();
    expect(container.querySelectorAll("[data-group]")).toHaveLength(0);
  });

  it("lists the count per state group on request", () => {
    render(<PlanningProgressBar progress={progress({ cancelled: 3 })} showBreakdown />);
    expect(screen.getByText(/planning.state_groups.cancelled/).textContent).toContain("3");
    expect(screen.getByText(/planning.state_groups.backlog/).textContent).toContain("0");
  });
});
