/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { WorkItemSchemaServiceError } from "@plane/services";
import type { TIssue } from "@plane/types";
import { WorkItemSchemaStore } from "@/store/work-item-schema.store";
import { fakeSchemaService, makeOption, makeProperty, makeTemplate, makeType } from "./test-utils";

const mocks = vi.hoisted(() => ({ store: undefined as unknown, setToast: vi.fn() }));

vi.mock("@plane/i18n", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@plane/blocks/toast", () => ({ setToast: mocks.setToast }));
vi.mock("@/hooks/store/use-work-item-schema", () => ({ useWorkItemSchema: () => mocks.store }));
vi.mock("@/hooks/store/use-label", () => ({ useLabel: () => ({ getProjectLabelIds: () => ["l1"] }) }));
vi.mock("@/hooks/store/use-member", () => ({
  useMember: () => ({ project: { getProjectMemberIds: () => ["u1"] } }),
}));
vi.mock("@/hooks/store/use-project-state", () => ({ useProjectState: () => ({ getProjectStateIds: () => ["s1"] }) }));

// oxlint-disable-next-line import/first -- the module under test must load after the mocks
import { useModalSchema } from "./use-modal-schema";

const severity = makeProperty("sev", {
  display_name: "Severity",
  property_type: "OPTION",
  is_required: true,
  options: [makeOption("o1", { name: "High" })],
});
const link = makeProperty("link", { display_name: "Link", property_type: "URL" });
const template = makeTemplate("tpl", {
  template_data: {
    name: "Crash report",
    description_html: "<p>Steps</p>",
    priority: "high",
    label_ids: ["l1", "l9"],
    assignee_ids: ["u1"],
    state_id: "s1",
    type_id: "bug",
    properties: { sev: "o1", link: "https://example.com" },
  },
});

async function setup(overrides: Parameters<typeof fakeSchemaService>[0] = {}) {
  const service = fakeSchemaService({
    getProjectFeatures: vi.fn().mockResolvedValue({ work_item_types: true }),
    listProjectTypes: vi.fn().mockResolvedValue([makeType("bug", { is_default: true })]),
    listTypeProperties: vi.fn().mockResolvedValue([severity, link]),
    listTemplates: vi.fn().mockResolvedValue([template]),
    ...overrides,
  });
  const store = new WorkItemSchemaStore({ service });
  await store.fetchProjectFeatures("acme", "p1");
  await store.fetchProjectTypes("acme", "p1");
  await store.fetchTemplates("acme");
  mocks.store = store;
  const hook = renderHook(() => useModalSchema());
  return { service, store, hook };
}

const watchType = (typeId: string | null, id?: string) =>
  ((name: string) => (name === "type_id" ? typeId : name === "id" ? id : undefined)) as unknown as Parameters<
    ReturnType<typeof useModalSchema>["handlePropertyValuesValidation"]
  >[0]["watch"];

describe("useModalSchema", () => {
  beforeEach(() => vi.clearAllMocks());

  it("starts a new work item with the project's default type", async () => {
    const { hook } = await setup();
    expect(hook.result.current.getIssueTypeIdOnProjectChange("p1")).toBe("bug");
    expect(hook.result.current.getIssueTypeIdOnProjectChange("elsewhere")).toBeNull();
  });

  it("prefills the form, the editor and the custom properties from a template", async () => {
    const { hook, service } = await setup();
    const reset = vi.fn();
    const setEditorValue = vi.fn();
    act(() => hook.result.current.setWorkItemTemplateId("tpl"));

    await act(() =>
      hook.result.current.handleTemplateChange({
        workspaceSlug: "acme",
        projectId: "p1",
        reset,
        editorRef: { current: { setEditorValue } } as never,
      })
    );

    const form = reset.mock.calls[0][0] as Partial<TIssue>;
    expect(form).toMatchObject({
      project_id: "p1",
      name: "Crash report",
      description_html: "<p>Steps</p>",
      priority: "high",
      label_ids: ["l1"],
      assignee_ids: ["u1"],
      state_id: "s1",
      type_id: "bug",
    });
    expect(setEditorValue).toHaveBeenCalledWith("<p>Steps</p>");
    expect(service.listTypeProperties).toHaveBeenCalledWith("acme", "p1", "bug");
    expect(hook.result.current.issuePropertyValues).toEqual({ sev: "o1", link: "https://example.com" });
    expect(hook.result.current.isApplyingTemplate).toBe(false);
  });

  it("checks the custom properties before the work item is saved", async () => {
    const { hook, store } = await setup();
    await store.fetchTypeProperties("acme", "p1", "bug");
    act(() => hook.result.current.setIssuePropertyValues({ link: "not a url" }));

    let valid = true;
    act(() => {
      valid = hook.result.current.handlePropertyValuesValidation({
        projectId: "p1",
        workspaceSlug: "acme",
        watch: watchType("bug"),
      });
    });

    expect(valid).toBe(false);
    expect(hook.result.current.issuePropertyValueErrors).toEqual({ sev: "required", link: "url" });
    // Without a type there is nothing to check.
    act(() => {
      valid = hook.result.current.handlePropertyValuesValidation({
        projectId: "p1",
        workspaceSlug: "acme",
        watch: watchType(null),
      });
    });
    expect(valid).toBe(true);
  });

  it("does not check values in the edit dialog or for a draft, which show no property fields", async () => {
    const { hook, store } = await setup();
    await store.fetchTypeProperties("acme", "p1", "bug");
    // A required property with no value: a new work item is refused...
    let valid = true;
    act(() => {
      valid = hook.result.current.handlePropertyValuesValidation({
        projectId: "p1",
        workspaceSlug: "acme",
        watch: watchType("bug"),
      });
    });
    expect(valid).toBe(false);
    // ...but an edit of an existing one (its values live in the sidebar) and a draft are saved.
    act(() => {
      valid = hook.result.current.handlePropertyValuesValidation({
        projectId: "p1",
        workspaceSlug: "acme",
        watch: watchType("bug", "item-1"),
      });
    });
    expect(valid).toBe(true);
    expect(hook.result.current.issuePropertyValueErrors).toEqual({});
    act(() => {
      valid = hook.result.current.handlePropertyValuesValidation({
        projectId: "p1",
        workspaceSlug: "acme",
        watch: watchType("bug"),
        isDraft: true,
      });
    });
    expect(valid).toBe(true);
  });

  it("saves the values on the new work item and reports the refused ones", async () => {
    const { hook, store, service } = await setup({
      setValue: vi
        .fn()
        .mockResolvedValueOnce({ id: "v1", property_id: "sev", value: "o1" })
        .mockRejectedValueOnce(new WorkItemSchemaServiceError(400, { error: "The value is not a valid URL." })),
    });
    await store.fetchTypeProperties("acme", "p1", "bug");
    act(() => hook.result.current.setIssuePropertyValues({ sev: "o1", link: "https://bad" }));

    await act(() =>
      hook.result.current.handleCreateUpdatePropertyValues({
        issueId: "w9",
        projectId: "p1",
        workspaceSlug: "acme",
        issueTypeId: "bug",
      })
    );

    expect(service.setValue).toHaveBeenCalledWith("acme", "p1", "w9", "sev", "o1");
    expect(service.setValue).toHaveBeenCalledWith("acme", "p1", "w9", "link", "https://bad");
    expect(mocks.setToast).toHaveBeenCalledWith({
      type: "warning",
      title: "work_item_schema.modal.values_failed",
      message: "Link: The value is not a valid URL.",
    });
    expect(hook.result.current.issuePropertyValues).toEqual({});
  });

  it("keeps no values on a draft", async () => {
    const { hook, store, service } = await setup();
    await store.fetchTypeProperties("acme", "p1", "bug");
    act(() => hook.result.current.setIssuePropertyValues({ sev: "o1" }));
    await act(() =>
      hook.result.current.handleCreateUpdatePropertyValues({
        issueId: "d1",
        projectId: "p1",
        workspaceSlug: "acme",
        issueTypeId: "bug",
        isDraft: true,
      })
    );
    expect(service.setValue).not.toHaveBeenCalled();
  });
});
