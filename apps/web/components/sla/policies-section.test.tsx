/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SlaServiceError } from "@plane/services";
import { SlaPolicyStore } from "@/store/sla-policy.store";
import { fakeSlaService, makePolicy } from "./test-utils";

const mocks = vi.hoisted(() => ({ store: undefined as unknown, setToast: vi.fn() }));

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) => (params ? `${key} ${JSON.stringify(params)}` : key),
  }),
}));
vi.mock("@plane/blocks/toast", () => ({ setToast: mocks.setToast }));
vi.mock("@/hooks/store/use-sla-policy", () => ({ useSlaPolicy: () => mocks.store }));
vi.mock("@/hooks/store/use-chat", () => ({
  useChat: () => ({ joinedChannels: [{ id: "ch1", name: "support" }], browsableChannels: [] }),
}));
vi.mock("@/hooks/store/use-project", () => ({
  useProject: () => ({ workspaceProjectIds: ["pr1"], getProjectById: () => ({ name: "App" }) }),
}));
vi.mock("@/components/global/timezone-select", () => ({
  TimezoneSelect: ({ value }: { value: string }) => <span data-testid="timezone">{value}</span>,
}));

// oxlint-disable-next-line import/first -- the module under test must load after the mocks
import { SlaPoliciesSection } from "./policies-section";

function setup(canManage: boolean, overrides: Parameters<typeof fakeSlaService>[0] = {}) {
  const service = fakeSlaService({
    listPolicies: vi
      .fn()
      .mockResolvedValue([
        makePolicy("a", { name: "Gold", match: { priorities: ["urgent"] } }),
        makePolicy("b", { name: "Standard", use_business_hours: true, timezone: "Europe/Berlin" }),
      ]),
    ...overrides,
  });
  mocks.store = new SlaPolicyStore({ service });
  render(<SlaPoliciesSection workspaceSlug="acme" canManage={canManage} />);
  return service;
}

describe("SlaPoliciesSection", () => {
  beforeEach(() => vi.clearAllMocks());

  it("lists the policies in order with what they apply to", async () => {
    setup(true);
    const rows = await screen.findAllByTestId("sla-policy");
    expect(rows.map((row) => within(row).getByText(/^(Gold|Standard)$/).textContent)).toEqual(["Gold", "Standard"]);
    expect(within(rows[0]).getByText("sla.priority.urgent")).toBeTruthy();
    expect(within(rows[1]).getByText(/sla.list.every_request/)).toBeTruthy();
    expect(within(rows[1]).getByText(/Europe\/Berlin/)).toBeTruthy();
  });

  it("lets an admin move a policy down", async () => {
    const service = setup(true);
    const [first] = await screen.findAllByTestId("sla-policy");
    expect((within(first).getByRole("button", { name: "sla.list.move_up" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(first).getByRole("button", { name: "sla.list.move_down" }));
    await waitFor(() => expect(service.reorderPolicies).toHaveBeenCalledWith("acme", ["b", "a"]));
  });

  it("is read-only for members", async () => {
    setup(false);
    await screen.findAllByTestId("sla-policy");
    expect(screen.queryByRole("button", { name: "sla.list.new_policy" })).toBeNull();
    expect(screen.queryByRole("button", { name: "sla.list.edit" })).toBeNull();
    expect(screen.queryByRole("button", { name: "sla.list.move_down" })).toBeNull();
    const switches = screen.getAllByRole("switch");
    expect(
      switches.every((item) => item.hasAttribute("disabled") || item.getAttribute("aria-disabled") === "true")
    ).toBe(true);
  });

  it("shows the empty state and a refusal", async () => {
    setup(true, { listPolicies: vi.fn().mockResolvedValue([]) });
    expect(await screen.findByText("sla.list.empty_title")).toBeTruthy();
    expect(screen.getByText("sla.list.empty_admin")).toBeTruthy();
  });

  it("shows why the list could not load", async () => {
    setup(false, { listPolicies: vi.fn().mockRejectedValue(new SlaServiceError(403, { error: "no" })) });
    expect((await screen.findByRole("alert")).textContent).toBe("sla.errors.forbidden");
  });

  it("creates a policy and shows the API's field errors next to the fields", async () => {
    const service = setup(true, {
      createPolicy: vi
        .fn()
        .mockRejectedValueOnce(
          new SlaServiceError(400, {
            error: "The SLA policy is not valid.",
            code: "INVALID_SLA_POLICY",
            errors: { "match.priorities": "Give priorities from none, low.", business_hours: "Unknown time zone." },
          })
        )
        .mockResolvedValueOnce(makePolicy("c", { name: "Silver" })),
    });
    await screen.findAllByTestId("sla-policy");
    fireEvent.click(screen.getByRole("button", { name: "sla.list.new_policy" }));
    fireEvent.change(await screen.findByLabelText("sla.form.name"), { target: { value: "Silver" } });
    fireEvent.click(screen.getByRole("button", { name: "sla.form.create" }));
    expect(await screen.findByText("Give priorities from none, low.")).toBeTruthy();
    expect(screen.getByText("Unknown time zone.")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toBe("sla.errors.invalid");
    const sent = service.createPolicy.mock.calls[0][1];
    expect(sent).toMatchObject({ name: "Silver", first_response_minutes: 60, resolution_minutes: 480 });
    expect(sent.pause_states).toEqual([{ name: "Waiting on customer" }]);
    fireEvent.click(screen.getByRole("button", { name: "sla.form.create" }));
    await waitFor(() => expect(mocks.setToast).toHaveBeenCalledWith({ type: "success", title: "sla.toasts.created" }));
  });

  it("refuses to save without a name", async () => {
    const service = setup(true);
    await screen.findAllByTestId("sla-policy");
    fireEvent.click(screen.getByRole("button", { name: "sla.list.new_policy" }));
    fireEvent.click(await screen.findByRole("button", { name: "sla.form.create" }));
    expect(await screen.findByText("sla.form.name_required")).toBeTruthy();
    expect(service.createPolicy).not.toHaveBeenCalled();
  });

  it("deletes a policy after confirming", async () => {
    const service = setup(true);
    const [first] = await screen.findAllByTestId("sla-policy");
    fireEvent.click(within(first).getByRole("button", { name: "sla.list.delete" }));
    fireEvent.click(await screen.findByRole("button", { name: "sla.delete_dialog.confirm" }));
    await waitFor(() => expect(service.deletePolicy).toHaveBeenCalledWith("acme", "a"));
    await waitFor(() => expect(screen.getAllByTestId("sla-policy")).toHaveLength(1));
  });
});
