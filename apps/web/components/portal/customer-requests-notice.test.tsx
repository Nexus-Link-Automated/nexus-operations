/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { TCustomerPortal } from "@plane/types";

vi.mock("@plane/i18n", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

// oxlint-disable-next-line import/first -- the module under test must load after the mocks
import { CustomerRequestsPortalNotice } from "./customer-requests-notice";

const portal = (overrides: Partial<TCustomerPortal> = {}): TCustomerPortal => ({
  customer_id: "c1",
  enabled: true,
  workspace_enabled: true,
  portal_url: null,
  contacts: [],
  ...overrides,
});

const serviceReturning = (value: Promise<TCustomerPortal>) => ({ customerPortal: vi.fn().mockReturnValue(value) });

describe("CustomerRequestsPortalNotice", () => {
  it("warns that contacts read the requests while the customer's portal is on", async () => {
    const service = serviceReturning(Promise.resolve(portal()));
    render(<CustomerRequestsPortalNotice workspaceSlug="acme" customerId="c1" service={service} />);
    expect((await screen.findByRole("note")).textContent).toBe("portal.customer.requests_visible");
    expect(service.customerPortal).toHaveBeenCalledWith("acme", "c1");
  });

  it.each([
    ["the customer's portal is off", portal({ enabled: false })],
    ["the workspace portal is off", portal({ workspace_enabled: false })],
  ])("says nothing when %s", async (_label, data) => {
    const service = serviceReturning(Promise.resolve(data));
    render(<CustomerRequestsPortalNotice workspaceSlug="acme" customerId="c1" service={service} />);
    await waitFor(() => expect(service.customerPortal).toHaveBeenCalled());
    await Promise.resolve();
    expect(screen.queryByRole("note")).toBeNull();
  });

  it("says nothing when the portal can't be read", async () => {
    const service = serviceReturning(Promise.reject(new Error("403")));
    render(<CustomerRequestsPortalNotice workspaceSlug="acme" customerId="c1" service={service} />);
    await waitFor(() => expect(service.customerPortal).toHaveBeenCalled());
    expect(screen.queryByRole("note")).toBeNull();
  });
});
