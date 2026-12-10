/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TUsagePriceList } from "@plane/types";
import UsagePricesPage from "./page";

const service = vi.hoisted(() => ({ list: vi.fn(), create: vi.fn(), update: vi.fn(), remove: vi.fn() }));

vi.mock("@plane/services", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@plane/services")>()),
  UsagePriceService: class {
    list = service.list;
    create = service.create;
    update = service.update;
    remove = service.remove;
  },
}));
vi.mock("@plane/blocks/toast", () => ({ setToast: vi.fn() }));

const PRICES: TUsagePriceList = {
  results: [
    {
      id: "p1",
      model: "claude-opus-5-5",
      input_per_million: 5,
      cached_input_per_million: null,
      output_per_million: 25,
      created_at: "",
      updated_at: "",
    },
  ],
  models_seen: [
    { model: "claude-opus-5-5", records: 4, unpriced: 0, has_price: true },
    { model: "gpt-test", records: 3, unpriced: 2, has_price: false },
  ],
};

function renderPage() {
  return render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <UsagePricesPage {...({} as Parameters<typeof UsagePricesPage>[0])} />
    </SWRConfig>
  );
}

beforeEach(() => {
  for (const fn of Object.values(service)) fn.mockReset();
  service.list.mockResolvedValue(PRICES);
});

describe("usage prices", () => {
  it("lists the prices and the models still without one", async () => {
    renderPage();
    const [row] = await screen.findAllByTestId("usage-price");
    expect(row!.textContent).toContain("claude-opus-5-5");
    expect(row!.textContent).toContain("$25");
    const seen = screen.getAllByTestId("usage-model-seen");
    expect(seen).toHaveLength(1);
    expect(seen[0]!.textContent).toContain("gpt-test");
  });

  it("says when nothing is priced", async () => {
    service.list.mockResolvedValue({ results: [], models_seen: [] });
    renderPage();
    expect(await screen.findByText(/No prices yet/)).toBeTruthy();
  });

  it("prices a reported model from its row", async () => {
    service.create.mockResolvedValue({});
    renderPage();
    await userEvent.click(await screen.findByRole("button", { name: /Set price: gpt-test/ }));
    const form = screen.getByTestId("usage-price-form");
    expect((within(form).getByLabelText(/^Model/) as HTMLInputElement).value).toBe("gpt-test");
    await userEvent.type(within(form).getByLabelText(/^Input/), "1.25");
    await userEvent.type(within(form).getByLabelText(/^Output/), "10");
    await userEvent.click(within(form).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(service.create).toHaveBeenCalledWith({
        model: "gpt-test",
        input_per_million: 1.25,
        cached_input_per_million: null,
        output_per_million: 10,
      })
    );
  });

  it("refuses a price that is not a number", async () => {
    renderPage();
    await userEvent.click(await screen.findByRole("button", { name: /Add price/ }));
    const form = screen.getByTestId("usage-price-form");
    await userEvent.type(within(form).getByLabelText(/^Model/), "m");
    await userEvent.type(within(form).getByLabelText(/^Input/), "cheap");
    await userEvent.click(within(form).getByRole("button", { name: "Save" }));
    expect(await within(form).findByText(/Enter a price like/)).toBeTruthy();
    expect(service.create).not.toHaveBeenCalled();
  });

  it("changes a price without its model, and deletes one after asking", async () => {
    service.update.mockResolvedValue({});
    service.remove.mockResolvedValue(undefined);
    renderPage();
    await userEvent.click(await screen.findByRole("button", { name: "Edit: claude-opus-5-5" }));
    const form = screen.getByTestId("usage-price-form");
    const output = within(form).getByLabelText(/^Output/);
    await userEvent.clear(output);
    await userEvent.type(output, "30");
    await userEvent.click(within(form).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(service.update).toHaveBeenCalledWith("p1", {
        input_per_million: 5,
        cached_input_per_million: null,
        output_per_million: 30,
      })
    );
    await userEvent.click(screen.getByRole("button", { name: "Delete: claude-opus-5-5" }));
    const dialog = await screen.findByRole("alertdialog");
    await userEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(service.remove).toHaveBeenCalledWith("p1"));
  });
});
