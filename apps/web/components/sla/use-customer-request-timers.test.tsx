/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SlaServiceError } from "@plane/services";
import { makeTimer } from "./test-utils";

const mocks = vi.hoisted(() => ({ listTimers: vi.fn() }));

vi.mock("./service", () => ({ slaService: { listTimers: mocks.listTimers } }));

// oxlint-disable-next-line import/first -- the module under test must load after the mocks
import { useCustomerRequestTimers } from "./use-customer-request-timers";

describe("useCustomerRequestTimers", () => {
  beforeEach(() => vi.clearAllMocks());

  it("maps the customer's timers by request, reading every page", async () => {
    mocks.listTimers
      .mockResolvedValueOnce({
        results: [
          makeTimer("t1", { customer_request: { id: "r1", name: "SSO" } }),
          makeTimer("t0", { customer_request: { id: "r1", name: "SSO" } }),
        ],
        nextCursor: "next",
      })
      .mockResolvedValueOnce({
        results: [makeTimer("t2", { customer_request: { id: "r2", name: "Export" } })],
        nextCursor: null,
      });
    const { result } = renderHook(() => useCustomerRequestTimers("acme", "c1", true));
    await waitFor(() => expect(Object.keys(result.current)).toEqual(["r1", "r2"]));
    // The newest timer of a request wins.
    expect(result.current.r1.id).toBe("t1");
    expect(mocks.listTimers).toHaveBeenNthCalledWith(1, "acme", { customer_id: "c1", cursor: null, perPage: 100 });
    expect(mocks.listTimers).toHaveBeenNthCalledWith(2, "acme", { customer_id: "c1", cursor: "next", perPage: 100 });
  });

  it("asks for nothing when disabled", () => {
    const { result } = renderHook(() => useCustomerRequestTimers("acme", "c1", false));
    expect(result.current).toEqual({});
    expect(mocks.listTimers).not.toHaveBeenCalled();
  });

  it("is empty when the API refuses", async () => {
    mocks.listTimers.mockRejectedValue(new SlaServiceError(403, {}));
    const { result } = renderHook(() => useCustomerRequestTimers("acme", "c1", true));
    await waitFor(() => expect(mocks.listTimers).toHaveBeenCalledTimes(1));
    expect(result.current).toEqual({});
  });

  it("reloads when the reload key changes", async () => {
    mocks.listTimers.mockResolvedValue({ results: [], nextCursor: null });
    const { rerender } = renderHook(({ key }) => useCustomerRequestTimers("acme", "c1", true, key), {
      initialProps: { key: "r1" },
    });
    await waitFor(() => expect(mocks.listTimers).toHaveBeenCalledTimes(1));
    rerender({ key: "r1,r2" });
    await waitFor(() => expect(mocks.listTimers).toHaveBeenCalledTimes(2));
  });
});
