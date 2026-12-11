/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { WorkItemSchemaServiceError } from "@plane/services";
import { WorkItemSchemaStore } from "@/store/work-item-schema.store";
import type { TRole } from "../test-utils";
import { fakeSchemaService, makeProperty, makeType, permissionsFor } from "../test-utils";

const mocks = vi.hoisted(() => ({
  store: undefined as unknown,
  role: "admin" as string,
  workspaceRole: "admin" as string,
  setToast: vi.fn(),
}));

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) => (params ? `${key} ${JSON.stringify(params)}` : key),
  }),
}));
vi.mock("@plane/blocks/toast", () => ({ setToast: mocks.setToast }));
vi.mock("@/hooks/store/use-work-item-schema", () => ({ useWorkItemSchema: () => mocks.store }));
vi.mock("@/hooks/store/use-member", () => ({
  useMember: () => ({ getUserDetails: () => undefined, workspace: { getWorkspaceMemberIds: () => [] } }),
}));
vi.mock("@/hooks/store/user", () => ({
  useUserPermissions: () => permissionsFor(mocks.role as TRole, mocks.workspaceRole as TRole),
}));

// oxlint-disable-next-line import/first -- the module under test must load after the mocks
import { WorkItemTypesSettings } from "./types-settings";

const bug = makeType("bug", { name: "Bug", description: "Defects", project_ids: ["p1"] });

async function setup(overrides: Parameters<typeof fakeSchemaService>[0] = {}) {
  const service = fakeSchemaService({
    getProjectFeatures: vi.fn().mockResolvedValue({ work_item_types: true }),
    listProjectTypes: vi.fn().mockResolvedValue([bug]),
    listWorkspaceTypes: vi.fn().mockResolvedValue([bug, makeType("story", { name: "Story" })]),
    listTypeProperties: vi
      .fn()
      .mockResolvedValue([
        makeProperty("a", { display_name: "Severity", is_required: true, issue_type_ids: ["bug"], sort_order: 1 }),
        makeProperty("b", { display_name: "Link", property_type: "URL", issue_type_ids: ["bug"], sort_order: 2 }),
      ]),
    ...overrides,
  });
  mocks.store = new WorkItemSchemaStore({ service });
  render(<WorkItemTypesSettings workspaceSlug="acme" projectId="p1" />);
  await screen.findByText("Bug");
  return service;
}

const button = (name: string) => screen.queryByRole("button", { name });

describe("WorkItemTypesSettings", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.role = "admin";
    mocks.workspaceRole = "admin";
  });

  it("lists the project's types and, opened, their properties in order", async () => {
    await setup();
    expect(screen.getByText("Defects")).toBeTruthy();
    fireEvent.click(button("work_item_schema.settings.types.show_properties")!);
    expect(await screen.findByText("Severity")).toBeTruthy();
    expect(screen.getByText("work_item_schema.settings.properties.required")).toBeTruthy();
    const rows = screen.getAllByTestId(/work-item-property-row-/).map((row) => row.dataset.testid);
    expect(rows).toEqual(["work-item-property-row-a", "work-item-property-row-b"]);
  });

  it("gives a workspace admin every action", async () => {
    await setup();
    expect(button("work_item_schema.settings.types.create")).toBeTruthy();
    expect(button("work_item_schema.settings.types.import")).toBeTruthy();
    expect(
      screen.getByRole("switch", { name: "work_item_schema.settings.types.enable" }).hasAttribute("data-disabled")
    ).toBe(false);
    fireEvent.click(button("work_item_schema.settings.types.show_properties")!);
    await screen.findByText("Severity");
    expect(button("work_item_schema.settings.properties.add")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "work_item_schema.settings.properties.move_up" }).length).toBe(2);
  });

  it("lets a project admin who is a workspace member choose types but not write the catalogue", async () => {
    mocks.workspaceRole = "member";
    await setup();
    expect(screen.getByText("work_item_schema.settings.types.catalogue_read_only")).toBeTruthy();
    expect(button("work_item_schema.settings.types.create")).toBeNull();
    expect(button("work_item_schema.settings.types.import")).toBeTruthy();
    fireEvent.click(button("work_item_schema.settings.types.show_properties")!);
    await screen.findByText("Severity");
    expect(button("work_item_schema.settings.properties.add")).toBeNull();
    expect(button("work_item_schema.settings.properties.move_up")).toBeNull();
  });

  it("is read only for a project member", async () => {
    mocks.role = "member";
    mocks.workspaceRole = "member";
    await setup();
    expect(screen.getByText("work_item_schema.settings.types.read_only")).toBeTruthy();
    expect(button("work_item_schema.settings.types.create")).toBeNull();
    expect(button("work_item_schema.settings.types.import")).toBeNull();
    expect(button("work_item_schema.settings.types.edit")).toBeNull();
    expect(
      screen.getByRole("switch", { name: "work_item_schema.settings.types.enable" }).hasAttribute("data-disabled")
    ).toBe(true);
  });

  it("switches types on and off for the project", async () => {
    const service = await setup({ updateProjectFeatures: vi.fn().mockResolvedValue({ work_item_types: false }) });
    fireEvent.click(screen.getByRole("switch", { name: "work_item_schema.settings.types.enable" }));
    await waitFor(() =>
      expect(service.updateProjectFeatures).toHaveBeenCalledWith("acme", "p1", { work_item_types: false })
    );
    expect(mocks.setToast).toHaveBeenCalledWith({
      type: "success",
      title: "work_item_schema.settings.types.disabled_toast",
    });
  });

  it("creates a type into the project", async () => {
    const service = await setup({
      createType: vi.fn().mockResolvedValue(makeType("new", { name: "Incident", project_ids: ["p1"] })),
    });
    fireEvent.click(button("work_item_schema.settings.types.create")!);
    fireEvent.click(await screen.findByRole("button", { name: "work_item_schema.settings.type_form.create" }));
    expect(await screen.findByText("work_item_schema.settings.type_form.name_required")).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/work_item_schema.settings.type_form.name/), {
      target: { value: "Incident" },
    });
    fireEvent.click(screen.getByRole("button", { name: "work_item_schema.settings.type_form.create" }));
    await waitFor(() =>
      expect(service.createType).toHaveBeenCalledWith("acme", {
        name: "Incident",
        description: "",
        is_active: true,
        project_ids: ["p1"],
      })
    );
    expect(await screen.findByText("Incident")).toBeTruthy();
  });

  it("shows the API's refusal to delete a type in use", async () => {
    await setup({
      deleteType: vi
        .fn()
        .mockRejectedValue(
          new WorkItemSchemaServiceError(400, { error: "3 work item(s) use the type.", code: "type_in_use" })
        ),
    });
    fireEvent.click(screen.getByRole("button", { name: "work_item_schema.settings.types.edit" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "work_item_schema.settings.types.delete" }));
    fireEvent.click(await screen.findByRole("button", { name: "delete" }));
    await waitFor(() =>
      expect(mocks.setToast).toHaveBeenCalledWith({
        type: "error",
        title: "work_item_schema.toasts.delete_failed",
        message: "3 work item(s) use the type.",
      })
    );
    expect(screen.getByText("Bug")).toBeTruthy();
  });

  it("shows an empty state", async () => {
    mocks.store = new WorkItemSchemaStore({
      service: fakeSchemaService({ getProjectFeatures: vi.fn().mockResolvedValue({ work_item_types: false }) }),
    });
    render(<WorkItemTypesSettings workspaceSlug="acme" projectId="p1" />);
    expect(await screen.findByText("work_item_schema.settings.types.empty_title")).toBeTruthy();
  });

  it("says when loading failed", async () => {
    mocks.store = new WorkItemSchemaStore({
      service: fakeSchemaService({ listProjectTypes: vi.fn().mockRejectedValue(new Error("offline")) }),
    });
    render(<WorkItemTypesSettings workspaceSlug="acme" projectId="p1" />);
    expect(await screen.findByText("work_item_schema.errors.generic")).toBeTruthy();
  });
});
