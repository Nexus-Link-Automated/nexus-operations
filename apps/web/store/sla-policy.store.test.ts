/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { describe, expect, it, vi } from "vitest";
import { SlaServiceError } from "@plane/services";
import { fakeSlaService, makePolicy } from "@/components/sla/test-utils";
import { SlaPolicyStore } from "./sla-policy.store";

/** A promise and the function that resolves it. */
const noop = () => undefined;

function deferred<T>() {
  let resolve: (value: T) => void = noop;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const refused = () => new SlaServiceError(403, { error: "Only workspace admins can manage SLA policies." });

describe("SlaPolicyStore", () => {
  it("loads, creates, changes and deletes policies", async () => {
    const service = fakeSlaService({ listPolicies: vi.fn().mockResolvedValue([makePolicy("a"), makePolicy("b")]) });
    const store = new SlaPolicyStore({ service });
    expect(store.getPolicies("acme")).toBeUndefined();
    await store.fetchPolicies("acme");
    expect(store.getPolicies("acme")?.map((p) => p.id)).toEqual(["a", "b"]);

    await store.createPolicy("acme", { name: "C" });
    expect(store.getPolicies("acme")?.map((p) => p.name)).toEqual(["Policy a", "Policy b", "C"]);

    await store.updatePolicy("acme", "a", { name: "Renamed" });
    expect(store.getPolicies("acme")?.[0].name).toBe("Renamed");

    await store.deletePolicy("acme", "b");
    expect(store.getPolicies("acme")?.map((p) => p.id)).toEqual(["a", "new"]);
    expect(service.deletePolicy).toHaveBeenCalledWith("acme", "b");
  });

  it("switches a policy at once and back when refused", async () => {
    const service = fakeSlaService({
      listPolicies: vi.fn().mockResolvedValue([makePolicy("a")]),
      updatePolicy: vi.fn().mockRejectedValue(refused()),
    });
    const store = new SlaPolicyStore({ service });
    await store.fetchPolicies("acme");
    const pending = store.setEnabled("acme", "a", false);
    expect(store.getPolicies("acme")?.[0].enabled).toBe(false);
    await expect(pending).rejects.toBeInstanceOf(SlaServiceError);
    expect(store.getPolicies("acme")?.[0].enabled).toBe(true);
  });

  it("moves a policy and saves the whole order", async () => {
    const service = fakeSlaService({
      listPolicies: vi.fn().mockResolvedValue([makePolicy("a"), makePolicy("b"), makePolicy("c")]),
    });
    const store = new SlaPolicyStore({ service });
    await store.fetchPolicies("acme");
    await store.movePolicy("acme", "c", -1);
    expect(service.reorderPolicies).toHaveBeenCalledWith("acme", ["a", "c", "b"]);
    expect(store.getPolicies("acme")?.map((p) => p.id)).toEqual(["a", "c", "b"]);
    // Already first: nothing to do.
    await store.movePolicy("acme", "a", -1);
    expect(service.reorderPolicies).toHaveBeenCalledTimes(1);
  });

  it("restores the order when the reorder is refused", async () => {
    const service = fakeSlaService({
      listPolicies: vi.fn().mockResolvedValue([makePolicy("a"), makePolicy("b")]),
      reorderPolicies: vi.fn().mockRejectedValue(refused()),
    });
    const store = new SlaPolicyStore({ service });
    await store.fetchPolicies("acme");
    await expect(store.movePolicy("acme", "a", 1)).rejects.toBeInstanceOf(SlaServiceError);
    expect(store.getPolicies("acme")?.map((p) => p.id)).toEqual(["a", "b"]);
  });

  it("a list requested before a change does not overwrite it", async () => {
    const list = deferred<unknown[]>();
    const service = fakeSlaService({ listPolicies: vi.fn(() => list.promise) });
    const store = new SlaPolicyStore({ service });
    const listing = store.fetchPolicies("acme");
    await store.createPolicy("acme", { name: "Fresh" });
    list.resolve([]);
    await listing;
    expect(store.getPolicies("acme")?.map((p) => p.name)).toEqual(["Fresh"]);
  });
});
