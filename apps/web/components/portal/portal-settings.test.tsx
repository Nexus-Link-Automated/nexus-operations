/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PortalServiceError } from "@plane/services";
import type { TPortalSettings } from "@plane/types";

const mocks = vi.hoisted(() => ({ setToast: vi.fn() }));

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) => (params ? `${key} ${JSON.stringify(params)}` : key),
  }),
}));
vi.mock("@plane/blocks/toast", () => ({ setToast: mocks.setToast }));
vi.mock("@/hooks/store/use-project", () => ({
  useProject: () => ({
    workspaceProjectIds: ["p1", "p2"],
    getProjectById: (id: string) =>
      id === "p1" ? { id: "p1", name: "Support", archived_at: null } : { id: "p2", name: "Old", archived_at: "x" },
  }),
}));

// oxlint-disable-next-line import/first -- the module under test must load after the mocks
import { PortalSettingsForm } from "./portal-settings";

const settings = (overrides: Partial<TPortalSettings> = {}): TPortalSettings => ({
  enabled: false,
  display_name: "",
  logo_url: "",
  intake_project_id: null,
  portal_url: "https://plane.test/spaces/portal/k3y/",
  email_configured: true,
  ...overrides,
});

function setup(overrides: Record<string, unknown> = {}) {
  const service = {
    settings: vi.fn().mockResolvedValue(settings()),
    updateSettings: vi
      .fn()
      .mockImplementation((_slug: string, data: Partial<TPortalSettings>) => Promise.resolve(settings({ ...data }))),
    ...overrides,
  };
  render(<PortalSettingsForm workspaceSlug="acme" service={service as never} />);
  return service;
}

describe("PortalSettingsForm", () => {
  beforeEach(() => vi.clearAllMocks());

  it("turns the portal on and shows its address", async () => {
    const service = setup();
    fireEvent.click(await screen.findByRole("switch", { name: "portal.settings.enable" }));
    await waitFor(() => expect(service.updateSettings).toHaveBeenCalledWith("acme", { enabled: true }));
    expect(await screen.findByText("https://plane.test/spaces/portal/k3y/")).toBeTruthy();
    expect(mocks.setToast).toHaveBeenCalledWith(expect.objectContaining({ title: "portal.settings.toasts.enabled" }));
  });

  it("warns when email is not set up", async () => {
    setup({ settings: vi.fn().mockResolvedValue(settings({ email_configured: false })) });
    expect(await screen.findByText("portal.settings.email_off")).toBeTruthy();
  });

  it("refuses a logo that is not https, then saves the branding", async () => {
    const service = setup();
    await screen.findByRole("switch", { name: "portal.settings.enable" });
    fireEvent.change(screen.getByLabelText(/portal.settings.fields.display_name/), {
      target: { value: " Acme Help " },
    });
    fireEvent.change(screen.getByLabelText(/portal.settings.fields.logo_url/), {
      target: { value: "http://x.test/l.png" },
    });
    fireEvent.click(screen.getByRole("button", { name: "portal.settings.save" }));
    expect(await screen.findByText("portal.settings.errors.logo_https")).toBeTruthy();
    expect(service.updateSettings).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText(/portal.settings.fields.logo_url/), {
      target: { value: "https://x.test/l.png" },
    });
    fireEvent.click(screen.getByRole("button", { name: "portal.settings.save" }));
    await waitFor(() =>
      expect(service.updateSettings).toHaveBeenCalledWith("acme", {
        display_name: "Acme Help",
        logo_url: "https://x.test/l.png",
        intake_project_id: null,
      })
    );
  });

  it("shows the API's refusal and a load failure", async () => {
    setup({ updateSettings: vi.fn().mockRejectedValue(new PortalServiceError(404, { code: "PROJECT_NOT_FOUND" })) });
    fireEvent.click(await screen.findByRole("button", { name: "portal.settings.save" }));
    await waitFor(() =>
      expect(mocks.setToast).toHaveBeenCalledWith(
        expect.objectContaining({ message: "portal.errors.PROJECT_NOT_FOUND" })
      )
    );
  });

  it("offers a retry when settings can't be read", async () => {
    const service = setup({ settings: vi.fn().mockRejectedValueOnce(new Error("x")).mockResolvedValue(settings()) });
    fireEvent.click(await screen.findByRole("button", { name: "portal.retry" }));
    await screen.findByRole("switch", { name: "portal.settings.enable" });
    expect(service.settings).toHaveBeenCalledTimes(2);
  });
});
