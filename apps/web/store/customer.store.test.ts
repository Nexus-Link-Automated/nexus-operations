/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { describe, expect, it, vi } from "vitest";
import { CustomerServiceError } from "@plane/services";
import {
  fakeCustomerService,
  listPage,
  makeCustomer,
  makeOption,
  makeProperty,
  makeRequest,
  makeWorkItem,
} from "@/components/customers/test-utils";
import { CustomerStore } from "./customer.store";

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

describe("CustomerStore", () => {
  it("keeps the newest list page and every customer it holds", async () => {
    const service = fakeCustomerService({
      list: vi.fn().mockResolvedValue(listPage([makeCustomer("c1"), makeCustomer("c2")], 30, 2)),
    });
    const store = new CustomerStore({ service });

    const page = await store.fetchCustomers("acme", { search: "cu", page: 0 });

    expect(page).toEqual({ ids: ["c1", "c2"], total_count: 30, total_pages: 2, query: { search: "cu", page: 0 } });
    expect(store.getListPage("acme")).toEqual(page);
    expect(store.getCustomer("c2")?.name).toBe("Customer c2");
    expect(service.list).toHaveBeenCalledWith("acme", { search: "cu", page: 0 });
  });

  it("drops a list answer that comes back after a newer request", async () => {
    const slow = deferred<ReturnType<typeof listPage>>();
    const service = fakeCustomerService({
      list: vi
        .fn()
        .mockReturnValueOnce(slow.promise)
        .mockResolvedValueOnce(listPage([makeCustomer("new")])),
    });
    const store = new CustomerStore({ service });

    const first = store.fetchCustomers("acme", { search: "o" });
    await store.fetchCustomers("acme", { search: "ne" });
    slow.resolve(listPage([makeCustomer("old")]));

    expect(await first).toBeUndefined();
    expect(store.getListPage("acme")?.ids).toEqual(["new"]);
  });

  it("ignores a failure of a list request that a newer one replaced, and throws the newest one's", async () => {
    let fail!: (error: unknown) => void;
    const slow = new Promise<never>((_, reject) => {
      fail = reject;
    });
    const refusal = new CustomerServiceError(500, {});
    const service = fakeCustomerService({
      list: vi
        .fn()
        .mockReturnValueOnce(slow)
        .mockResolvedValueOnce(listPage([makeCustomer("new")]))
        .mockRejectedValueOnce(refusal),
    });
    const store = new CustomerStore({ service });

    const first = store.fetchCustomers("acme", { search: "o" });
    await store.fetchCustomers("acme", { search: "ne" });
    fail(new CustomerServiceError(0, undefined));

    expect(await first).toBeUndefined();
    expect(store.getListPage("acme")?.ids).toEqual(["new"]);
    await expect(store.fetchCustomers("acme", { search: "x" })).rejects.toBe(refusal);
  });

  it("creates, updates and removes customers, keeping the list and work item panels current", async () => {
    const service = fakeCustomerService({
      list: vi.fn().mockResolvedValue(listPage([makeCustomer("c1")])),
      listForWorkItem: vi.fn().mockResolvedValue([makeCustomer("c1")]),
      create: vi.fn().mockResolvedValue(makeCustomer("c2", { name: "Globex" })),
      update: vi.fn().mockResolvedValue(makeCustomer("c1", { name: "Renamed" })),
    });
    const store = new CustomerStore({ service });
    await store.fetchCustomers("acme", {});
    await store.fetchWorkItemCustomers("acme", "w1");

    expect((await store.createCustomer("acme", { name: "Globex" })).id).toBe("c2");
    expect(store.getCustomer("c2")?.name).toBe("Globex");

    await store.updateCustomer("acme", "c1", { name: "Renamed" });
    expect(store.getCustomer("c1")?.name).toBe("Renamed");
    expect(store.workItemCustomersMap.w1[0].name).toBe("Renamed");

    await store.removeCustomer("acme", "c1");
    expect(service.remove).toHaveBeenCalledWith("acme", "c1");
    expect(store.getCustomer("c1")).toBeUndefined();
    expect(store.getListPage("acme")).toMatchObject({ ids: [], total_count: 0 });
    expect(store.workItemCustomersMap.w1).toEqual([]);
  });

  it("throws the API's refusal and changes nothing", async () => {
    const refusal = new CustomerServiceError(400, { error: "A customer with this name already exists." });
    const service = fakeCustomerService({ update: vi.fn().mockRejectedValue(refusal) });
    const store = new CustomerStore({ service });
    store.customerMap.c1 = makeCustomer("c1", { name: "Acme" });

    await expect(store.updateCustomer("acme", "c1", { name: "Globex" })).rejects.toBe(refusal);
    expect(store.getCustomer("c1")?.name).toBe("Acme");
  });

  it("manages properties and removes an option from the property and from customers' values", async () => {
    const tier = makeProperty("p1", {
      property_type: "OPTION",
      options: [makeOption("o1", "Gold"), makeOption("o2", "Silver")],
    });
    const service = fakeCustomerService({
      listProperties: vi.fn().mockResolvedValue([tier]),
      createProperty: vi.fn().mockResolvedValue(makeProperty("p2")),
      updateProperty: vi.fn().mockResolvedValue({ ...tier, display_name: "Plan" }),
      getValues: vi.fn().mockResolvedValue({ p1: ["o1"], p2: ["hello"] }),
    });
    const store = new CustomerStore({ service });
    await store.fetchProperties("acme");
    await store.fetchValues("acme", "c1");

    await store.createProperty("acme", { display_name: "Notes", property_type: "TEXT" });
    expect(store.getProperties("acme")?.map((p) => p.id)).toEqual(["p1", "p2"]);
    await store.updateProperty("acme", "p1", { display_name: "Plan" });
    expect(store.getProperties("acme")?.[0].display_name).toBe("Plan");

    await store.removePropertyOption("acme", "p1", "o1");
    expect(store.getProperties("acme")?.[0].options.map((o) => o.name)).toEqual(["Silver"]);
    expect(store.valuesMap.c1.p1).toEqual([]);

    await store.removeProperty("acme", "p2");
    expect(store.getProperties("acme")?.map((p) => p.id)).toEqual(["p1"]);
    expect(store.valuesMap.c1).toEqual({ p1: [] });
  });

  it("saves property values and keeps the API's answer", async () => {
    const service = fakeCustomerService({ setValues: vi.fn().mockResolvedValue({ p1: ["True"] }) });
    const store = new CustomerStore({ service });

    await store.setValues("acme", "c1", { p1: ["true"] });

    expect(service.setValues).toHaveBeenCalledWith("acme", "c1", { p1: ["true"] });
    expect(store.valuesMap.c1).toEqual({ p1: ["True"] });
  });

  it("keeps requests and the customer's request count current", async () => {
    const service = fakeCustomerService({
      listRequests: vi.fn().mockResolvedValue([makeRequest("r1")]),
      createRequest: vi.fn().mockResolvedValue(makeRequest("r2")),
      updateRequest: vi.fn().mockResolvedValue(makeRequest("r1", { name: "Renamed", work_item_ids: ["w1"] })),
      listWorkItems: vi.fn().mockResolvedValue([makeWorkItem("w1")]),
    });
    const store = new CustomerStore({ service });
    store.customerMap.c1 = makeCustomer("c1", { customer_request_count: 1 });
    await store.fetchRequests("acme", "c1");

    await store.createRequest("acme", "c1", { name: "SSO" });
    expect(store.requestsMap.c1.map((r) => r.id)).toEqual(["r2", "r1"]);
    expect(store.getCustomer("c1")?.customer_request_count).toBe(2);

    await store.updateRequest("acme", "c1", "r1", { name: "Renamed", work_item_ids: ["w1"] });
    expect(store.requestsMap.c1[1].name).toBe("Renamed");
    expect(store.workItemsMap.c1.map((w) => w.id)).toEqual(["w1"]);

    service.listWorkItems.mockResolvedValue([]);
    await store.removeRequest("acme", "c1", "r1");
    expect(store.requestsMap.c1.map((r) => r.id)).toEqual(["r2"]);
    expect(store.getCustomer("c1")?.customer_request_count).toBe(1);
    expect(store.workItemsMap.c1).toEqual([]);
  });

  it("converts a request and reloads the customer's work items", async () => {
    const converted = {
      work_item: {
        id: "w9",
        name: "SSO",
        sequence_id: 9,
        project_id: "p1",
        project__identifier: "NX",
        state_id: "s1",
        priority: "none",
      },
      customer_request: makeRequest("r1", { work_item_ids: ["w9"] }),
    };
    const service = fakeCustomerService({
      listRequests: vi.fn().mockResolvedValue([makeRequest("r1")]),
      convertRequest: vi.fn().mockResolvedValue(converted),
      listWorkItems: vi.fn().mockResolvedValue([makeWorkItem("w9")]),
    });
    const store = new CustomerStore({ service });
    await store.fetchRequests("acme", "c1");

    expect(await store.convertRequest("acme", "c1", "r1", { project_id: "p1" })).toBe(converted);
    expect(service.convertRequest).toHaveBeenCalledWith("acme", "c1", "r1", { project_id: "p1" });
    expect(store.requestsMap.c1[0].work_item_ids).toEqual(["w9"]);
    expect(store.workItemsMap.c1.map((w) => w.id)).toEqual(["w9"]);
  });

  it("links and unlinks work items, reloading only the lists already loaded", async () => {
    const service = fakeCustomerService({
      listWorkItems: vi.fn().mockResolvedValue([makeWorkItem("w1")]),
      listRequests: vi.fn().mockResolvedValue([makeRequest("r1", { work_item_ids: ["w1"] })]),
    });
    const store = new CustomerStore({ service });

    await store.linkWorkItems("acme", "c1", ["w1"]);
    expect(service.linkWorkItems).toHaveBeenCalledWith("acme", "c1", ["w1"], undefined);
    // Nothing was loaded yet, so nothing is fetched.
    expect(service.listWorkItems).not.toHaveBeenCalled();

    await store.fetchWorkItems("acme", "c1");
    await store.fetchRequests("acme", "c1");
    await store.linkWorkItems("acme", "c1", ["w1"], "r1");
    expect(service.linkWorkItems).toHaveBeenLastCalledWith("acme", "c1", ["w1"], "r1");
    expect(service.listWorkItems).toHaveBeenCalledTimes(2);
    expect(service.listRequests).toHaveBeenCalledTimes(2);

    await store.unlinkWorkItem("acme", "c1", "w1", "r1");
    expect(service.unlinkWorkItem).toHaveBeenCalledWith("acme", "c1", "w1", "r1");
    expect(service.listWorkItems).toHaveBeenCalledTimes(3);
  });

  it("links a customer from a work item and unlinks it", async () => {
    const service = fakeCustomerService({
      listForWorkItem: vi
        .fn()
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([makeCustomer("c1")]),
    });
    const store = new CustomerStore({ service });
    await store.fetchWorkItemCustomers("acme", "w1");

    await store.linkCustomerToWorkItem("acme", "w1", "c1");
    expect(service.linkWorkItems).toHaveBeenCalledWith("acme", "c1", ["w1"]);
    expect(store.workItemCustomersMap.w1.map((c) => c.id)).toEqual(["c1"]);

    await store.unlinkCustomerFromWorkItem("acme", "w1", "c1");
    expect(service.unlinkWorkItem).toHaveBeenCalledWith("acme", "c1", "w1");
    expect(store.workItemCustomersMap.w1).toEqual([]);
  });
});
