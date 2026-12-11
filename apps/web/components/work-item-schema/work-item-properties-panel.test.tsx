/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { WorkItemSchemaServiceError } from "@plane/services";
import { WorkItemSchemaStore } from "@/store/work-item-schema.store";
import type { TRole } from "./test-utils";
import { fakeSchemaService, makeProperty, makeType, permissionsFor } from "./test-utils";

const mocks = vi.hoisted(() => ({
  store: undefined as unknown,
  role: "member" as string,
  issue: { id: "w1", project_id: "p1", type_id: "bug" as string | null },
  setToast: vi.fn(),
}));

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("@plane/blocks/toast", () => ({ setToast: mocks.setToast }));
vi.mock("@/hooks/store/use-work-item-schema", () => ({ useWorkItemSchema: () => mocks.store }));
vi.mock("@/hooks/store/use-issue-detail", () => ({
  useIssueDetail: () => ({ issue: { getIssueById: () => mocks.issue } }),
}));
vi.mock("@/hooks/store/use-member", () => ({
  useMember: () => ({ getUserDetails: () => undefined, workspace: { getWorkspaceMemberIds: () => [] } }),
}));
vi.mock("@/hooks/store/user", () => ({
  useUserPermissions: () => permissionsFor(mocks.role as TRole),
}));

// oxlint-disable-next-line import/first -- the module under test must load after the mocks
import { WorkItemPropertiesPanel } from "./work-item-properties-panel";

const severity = makeProperty("sev", { display_name: "Severity", is_required: true, issue_type_ids: ["bug"] });
const link = makeProperty("link", { display_name: "Link", property_type: "URL", issue_type_ids: ["bug"] });

async function setup(overrides: Parameters<typeof fakeSchemaService>[0] = {}, enabled = true) {
  const service = fakeSchemaService({
    getProjectFeatures: vi.fn().mockResolvedValue({ work_item_types: enabled }),
    listProjectTypes: vi
      .fn()
      .mockResolvedValue([makeType("bug", { name: "Bug" }), makeType("story", { name: "Story" })]),
    listTypeProperties: vi.fn().mockResolvedValue([severity, link]),
    listValues: vi.fn().mockResolvedValue([{ id: "v", property_id: "sev", value: "S1" }]),
    ...overrides,
  });
  mocks.store = new WorkItemSchemaStore({ service });
  const updateIssue = vi.fn().mockResolvedValue(undefined);
  render(
    <WorkItemPropertiesPanel
      workspaceSlug="acme"
      projectId="p1"
      issueId="w1"
      updateIssue={updateIssue}
      disabled={false}
    />
  );
  return { service, updateIssue };
}

describe("WorkItemPropertiesPanel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.role = "member";
    mocks.issue = { id: "w1", project_id: "p1", type_id: "bug" };
  });

  it("shows the type and its properties with their values", async () => {
    const { service } = await setup();
    expect(await screen.findByLabelText("Severity")).toBeTruthy();
    expect((screen.getByLabelText("Severity") as HTMLInputElement).value).toBe("S1");
    expect(screen.getByRole("combobox", { name: "work_item_schema.panel.type" }).textContent).toContain("Bug");
    expect(screen.getByText("Severity *")).toBeTruthy();
    expect(service.listTypeProperties).toHaveBeenCalledWith("acme", "p1", "bug");
    expect(service.listValues).toHaveBeenCalledWith("acme", "p1", "w1");
  });

  it("shows nothing when the project does not use types", async () => {
    const { service } = await setup({}, false);
    await waitFor(() => expect(service.getProjectFeatures).toHaveBeenCalled());
    expect(screen.queryByText("work_item_schema.panel.title")).toBeNull();
  });

  it("shows only the type picker for a work item without a type", async () => {
    mocks.issue = { id: "w1", project_id: "p1", type_id: null };
    const { service } = await setup();
    expect(await screen.findByRole("combobox", { name: "work_item_schema.panel.type" })).toBeTruthy();
    expect(service.listTypeProperties).not.toHaveBeenCalled();
    expect(screen.queryByLabelText("Severity")).toBeNull();
  });

  it("saves a typed value when it loses focus", async () => {
    const { service } = await setup({
      setValue: vi.fn().mockResolvedValue({ id: "v2", property_id: "link", value: "https://example.com" }),
    });
    const input = await screen.findByLabelText("Link");
    fireEvent.change(input, { target: { value: "https://example.com" } });
    fireEvent.blur(input);
    await waitFor(() =>
      expect(service.setValue).toHaveBeenCalledWith("acme", "p1", "w1", "link", "https://example.com")
    );
  });

  it("refuses an invalid value without asking the API", async () => {
    const { service } = await setup();
    const input = await screen.findByLabelText("Link");
    fireEvent.change(input, { target: { value: "not a url" } });
    fireEvent.blur(input);
    expect(await screen.findByText("work_item_schema.value.errors.url")).toBeTruthy();
    expect(service.setValue).not.toHaveBeenCalled();
  });

  it("refuses to clear a required property", async () => {
    const { service } = await setup();
    const input = await screen.findByLabelText("Severity");
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.blur(input);
    expect(await screen.findByText("work_item_schema.value.errors.required")).toBeTruthy();
    expect(service.deleteValue).not.toHaveBeenCalled();
  });

  it("shows the API's refusal", async () => {
    await setup({
      setValue: vi
        .fn()
        .mockRejectedValue(new WorkItemSchemaServiceError(400, { error: "The value is not a valid URL." })),
    });
    const input = await screen.findByLabelText("Link");
    fireEvent.change(input, { target: { value: "https://ok.example.com" } });
    fireEvent.blur(input);
    expect(await screen.findByText("The value is not a valid URL.")).toBeTruthy();
    expect(mocks.setToast).toHaveBeenCalledWith(expect.objectContaining({ type: "error" }));
  });

  it("is read only for a guest", async () => {
    mocks.role = "guest";
    await setup();
    const input = (await screen.findByLabelText("Severity")) as HTMLInputElement;
    expect(input.disabled).toBe(true);
    expect(screen.getByRole("combobox", { name: "work_item_schema.panel.type" }).hasAttribute("data-disabled")).toBe(
      true
    );
  });
});
