/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { EInboxIssueSource } from "@plane/types";

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) => (params ? `${key} ${JSON.stringify(params)}` : key),
  }),
}));

// oxlint-disable-next-line import/first -- the module under test must load after the mocks
import { UnverifiedSender } from "./unverified-sender";

describe("UnverifiedSender", () => {
  it("marks an email's sender as unverified, with the address as text", () => {
    render(<UnverifiedSender source={EInboxIssueSource.EMAIL} email={'<img src=x onerror="alert(1)">@acme.example'} />);
    const sender = screen.getByTestId("unverified-sender");
    expect(sender.textContent).toContain("intake_sender.unverified");
    expect(sender.textContent).toContain(
      'intake_sender.from {"email":"<img src=x onerror=\\"alert(1)\\">@acme.example"}'
    );
    // The warning is reachable without hovering (keyboard focus, screen readers).
    expect(sender.textContent).toContain("intake_sender.unverified_tooltip");
    expect(sender.querySelector("[tabindex='0']")).not.toBeNull();
    expect(document.querySelector("img")).toBeNull();
  });

  it("marks a web form's sender even when the address is not known", () => {
    render(<UnverifiedSender source={EInboxIssueSource.FORMS} />);
    const sender = screen.getByTestId("unverified-sender");
    expect(sender.textContent).toContain("intake_sender.via_form");
    expect(sender.textContent).toContain("intake_sender.unverified");
  });

  it("shows only the badge in the compact list form", () => {
    render(<UnverifiedSender source={EInboxIssueSource.EMAIL} email="ann@acme.example" compact />);
    const sender = screen.getByTestId("unverified-sender");
    expect(sender.textContent).not.toContain("ann@acme.example");
    expect(sender.textContent).toContain("intake_sender.unverified");
  });

  it("shows nothing for an item made in the app", () => {
    const { container } = render(<UnverifiedSender source={EInboxIssueSource.IN_APP} email="ann@acme.example" />);
    expect(container.innerHTML).toBe("");
    render(<UnverifiedSender source={undefined} />);
    expect(screen.queryByTestId("unverified-sender")).toBeNull();
  });
});
