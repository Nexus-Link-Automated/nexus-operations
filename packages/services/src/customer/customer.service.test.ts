/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { describe, expect, it, vi } from "vitest";
import { CustomerService, CustomerServiceError } from "./customer.service";

type TSpied = {
  get: () => Promise<unknown>;
  post: () => Promise<unknown>;
  patch: () => Promise<unknown>;
  delete: () => Promise<unknown>;
};

function service() {
  const customers = new CustomerService("http://api");
  const spied = customers as unknown as TSpied;
  return {
    customers,
    get: vi.spyOn(spied, "get"),
    post: vi.spyOn(spied, "post"),
    patch: vi.spyOn(spied, "patch"),
    remove: vi.spyOn(spied, "delete"),
  };
}

const page = <T>(results: T[], more = false) => ({
  data: { results, total_count: results.length, total_pages: 1, next_page_results: more, prev_page_results: false },
});

describe("CustomerService", () => {
  it("lists a page with search, sort and property filters as the API's query params", async () => {
    const { customers, get } = service();
    get.mockResolvedValue({
      data: {
        results: [{ id: "c1" }],
        total_count: 51,
        total_pages: 3,
        next_page_results: true,
        prev_page_results: true,
      },
    });

    const result = await customers.list("acme", {
      search: "  globex ",
      order_by: "-name",
      page: 1,
      per_page: 25,
      property_filters: { p1: ["o1", "o2"], p2: ["true"] },
    });

    expect(result).toEqual({
      results: [{ id: "c1" }],
      total_count: 51,
      total_pages: 3,
      next_page_results: true,
      prev_page_results: true,
    });
    const [url, config] = get.mock.lastCall as unknown as [string, { params: URLSearchParams }];
    expect(url).toBe("/api/workspaces/acme/customers/");
    expect(config.params.toString()).toBe(
      "per_page=25&cursor=25%3A1%3A0&query=globex&order_by=-name&property_filter=p1%3Ao1&property_filter=p1%3Ao2&property_filter=p2%3Atrue"
    );
  });

  it("asks for the first page of 25 by default, and a work item's customers by name", async () => {
    const { customers, get } = service();
    get.mockResolvedValue(page([{ id: "c1" }]));

    await customers.list("acme");
    let params = (get.mock.lastCall as unknown as [string, { params: URLSearchParams }])[1].params;
    expect(params.toString()).toBe("per_page=25&cursor=25%3A0%3A0");

    expect(await customers.listForWorkItem("acme", "w1")).toEqual([{ id: "c1" }]);
    params = (get.mock.lastCall as unknown as [string, { params: URLSearchParams }])[1].params;
    expect(params.get("work_item_id")).toBe("w1");
    expect(params.get("order_by")).toBe("name");
  });

  it("uses the session routes for customers, requests, values and links", async () => {
    const { customers, get, post, patch, remove } = service();
    get.mockResolvedValue({ data: { id: "c1" } });
    post.mockResolvedValue({ data: { id: "x" } });
    patch.mockResolvedValue({ data: { id: "x" } });
    remove.mockResolvedValue({ status: 204 });

    await customers.retrieve("acme", "c1");
    expect(get).toHaveBeenLastCalledWith("/api/workspaces/acme/customers/c1/");
    await customers.create("acme", { name: "Globex" });
    // Never the API's upsert: a same-named customer is refused, not overwritten.
    expect(post).toHaveBeenLastCalledWith(
      "/api/workspaces/acme/customers/",
      { name: "Globex" },
      { params: { upsert: "false" } }
    );
    await customers.update("acme", "c1", { stage: "lead" });
    expect(patch).toHaveBeenLastCalledWith("/api/workspaces/acme/customers/c1/", { stage: "lead" });
    expect(await customers.remove("acme", "c1")).toBeUndefined();
    expect(remove).toHaveBeenLastCalledWith("/api/workspaces/acme/customers/c1/");

    await customers.getValues("acme", "c1");
    expect(get).toHaveBeenLastCalledWith("/api/workspaces/acme/customers/c1/property-values/");
    await customers.setValues("acme", "c1", { p1: ["Gold"] });
    expect(post).toHaveBeenLastCalledWith("/api/workspaces/acme/customers/c1/property-values/", {
      customer_property_values: { p1: ["Gold"] },
    });

    await customers.createRequest("acme", "c1", { name: "SSO" });
    expect(post).toHaveBeenLastCalledWith("/api/workspaces/acme/customers/c1/requests/", { name: "SSO" });
    await customers.updateRequest("acme", "c1", "r1", { link: null });
    expect(patch).toHaveBeenLastCalledWith("/api/workspaces/acme/customers/c1/requests/r1/", { link: null });
    await customers.removeRequest("acme", "c1", "r1");
    expect(remove).toHaveBeenLastCalledWith("/api/workspaces/acme/customers/c1/requests/r1/");
    await customers.convertRequest("acme", "c1", "r1", { project_id: "p1" });
    expect(post).toHaveBeenLastCalledWith("/api/workspaces/acme/customers/c1/requests/r1/convert/", {
      project_id: "p1",
    });

    get.mockResolvedValue({ data: [{ id: "w1" }] });
    expect(await customers.listWorkItems("acme", "c1")).toEqual([{ id: "w1" }]);
    expect(get).toHaveBeenLastCalledWith("/api/workspaces/acme/customers/c1/issues/");
    await customers.linkWorkItems("acme", "c1", ["w1", "w2"]);
    expect(post).toHaveBeenLastCalledWith("/api/workspaces/acme/customers/c1/issues/", { issue_ids: ["w1", "w2"] }, {});
    await customers.linkWorkItems("acme", "c1", ["w1"], "r1");
    expect(post).toHaveBeenLastCalledWith(
      "/api/workspaces/acme/customers/c1/issues/",
      { issue_ids: ["w1"] },
      { params: { customer_request_id: "r1" } }
    );
    await customers.unlinkWorkItem("acme", "c1", "w1");
    expect(remove).toHaveBeenLastCalledWith("/api/workspaces/acme/customers/c1/issues/w1/", undefined, {});
    await customers.unlinkWorkItem("acme", "c1", "w1", "r1");
    expect(remove).toHaveBeenLastCalledWith("/api/workspaces/acme/customers/c1/issues/w1/", undefined, {
      params: { customer_request_id: "r1" },
    });
  });

  it("uses the session routes for properties and options", async () => {
    const { customers, post, patch, remove } = service();
    post.mockResolvedValue({ data: { id: "p1" } });
    patch.mockResolvedValue({ data: { id: "p1" } });
    remove.mockResolvedValue({ status: 204 });

    await customers.createProperty("acme", {
      display_name: "Tier",
      property_type: "OPTION",
      options: [{ name: "Gold" }],
    });
    expect(post).toHaveBeenLastCalledWith("/api/workspaces/acme/customer-properties/", {
      display_name: "Tier",
      property_type: "OPTION",
      options: [{ name: "Gold" }],
    });
    await customers.updateProperty("acme", "p1", { is_required: true });
    expect(patch).toHaveBeenLastCalledWith("/api/workspaces/acme/customer-properties/p1/", { is_required: true });
    await customers.removeProperty("acme", "p1");
    expect(remove).toHaveBeenLastCalledWith("/api/workspaces/acme/customer-properties/p1/");
    await customers.removePropertyOption("acme", "p1", "o1");
    expect(remove).toHaveBeenLastCalledWith("/api/workspaces/acme/customer-properties/p1/options/o1/");
  });

  it("reads every page of properties and requests", async () => {
    const { customers, get } = service();
    get.mockResolvedValueOnce(page([{ id: "p1" }], true)).mockResolvedValueOnce(page([{ id: "p2" }]));

    expect(await customers.listProperties("acme")).toEqual([{ id: "p1" }, { id: "p2" }]);
    expect(get).toHaveBeenNthCalledWith(1, "/api/workspaces/acme/customer-properties/", {
      params: { per_page: 100, cursor: "100:0:0" },
    });
    expect(get).toHaveBeenNthCalledWith(2, "/api/workspaces/acme/customer-properties/", {
      params: { per_page: 100, cursor: "100:1:0" },
    });

    get.mockResolvedValueOnce(page([{ id: "r1" }]));
    expect(await customers.listRequests("acme", "c1")).toEqual([{ id: "r1" }]);
    expect(get).toHaveBeenLastCalledWith("/api/workspaces/acme/customers/c1/requests/", {
      params: { per_page: 100, cursor: "100:0:0" },
    });
  });

  it("throws the API's refusal with its status, message and code", async () => {
    const { customers, post } = service();
    post.mockRejectedValue({
      response: {
        status: 400,
        data: { error: "A customer with this name already exists.", code: "CUSTOMER_NAME_EXISTS" },
      },
    });

    const created = await customers.create("acme", { name: "Acme" }).catch((caught: unknown) => caught);
    expect(created).toBeInstanceOf(CustomerServiceError);
    expect((created as CustomerServiceError).status).toBe(400);
    expect((created as CustomerServiceError).code).toBe("CUSTOMER_NAME_EXISTS");
    expect((created as CustomerServiceError).message).toBe("A customer with this name already exists.");
  });

  it("names a network failure", async () => {
    const { customers, get } = service();
    get.mockRejectedValue(new Error("Network Error"));

    const error = (await customers.retrieve("acme", "c1").catch((caught: unknown) => caught)) as CustomerServiceError;
    expect(error.status).toBe(0);
    expect(error.code).toBeNull();
    expect(error.message).toBe("Customer request failed (network error)");
  });
});
