/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ setToast: vi.fn() }));

vi.mock("@plane/i18n", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@plane/blocks/toast", () => ({ setToast: mocks.setToast }));
vi.mock("@/hooks/store/use-workspace", () => ({ useWorkspace: () => ({ getWorkspaceBySlug: () => ({ id: "ws" }) }) }));
vi.mock("@/services/workspace.service", () => ({
  WorkspaceService: class {
    searchEntity() {
      return Promise.resolve({});
    }
  },
}));
// The editor is Plane's own; here it is a text box that reports HTML as the real one does.
vi.mock("@/components/editor/rich-text", () => ({
  RichTextEditor: (props: {
    editable: boolean;
    initialValue: string;
    onChange?: (json: object, html: string) => void;
  }) =>
    props.editable ? (
      <textarea
        aria-label="editor"
        defaultValue={props.initialValue}
        onChange={(event) => props.onChange?.({ type: "doc" }, `<p>${event.target.value}</p>`)}
      />
    ) : (
      <div data-testid="read-only">{props.initialValue}</div>
    ),
}));

// oxlint-disable-next-line import/first -- the module under test must load after the mocks
import { isEmptyHtml, PlanningRichTextSection } from "./rich-text-section";

describe("PlanningRichTextSection", () => {
  beforeEach(() => vi.clearAllMocks());

  it("shows the text read-only, with Edit only for those who may change it", () => {
    const { rerender } = render(
      <PlanningRichTextSection
        workspaceSlug="acme"
        editorId="x"
        title="Description"
        html="<p>Hello</p>"
        emptyText="Nothing"
        canEdit={false}
        onSave={vi.fn()}
      />
    );
    expect(screen.getByTestId("read-only").textContent).toBe("<p>Hello</p>");
    expect(screen.queryByRole("button", { name: "planning.rich_text.edit" })).toBeNull();
    rerender(
      <PlanningRichTextSection
        workspaceSlug="acme"
        editorId="x"
        title="Description"
        html="<p></p>"
        emptyText="Nothing"
        canEdit
        onSave={vi.fn()}
      />
    );
    expect(screen.getByText("Nothing")).toBeTruthy();
    expect(screen.getByRole("button", { name: "planning.rich_text.edit" })).toBeTruthy();
  });

  it("saves the edited HTML and JSON", async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(
      <PlanningRichTextSection
        workspaceSlug="acme"
        editorId="x"
        title="Description"
        html="<p>Old</p>"
        emptyText="Nothing"
        canEdit
        onSave={onSave}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "planning.rich_text.edit" }));
    fireEvent.change(screen.getByLabelText("editor"), { target: { value: "New" } });
    fireEvent.click(screen.getByRole("button", { name: "planning.rich_text.save" }));

    await waitFor(() => expect(onSave).toHaveBeenCalledWith("<p>New</p>", { type: "doc" }));
    await waitFor(() => expect(screen.queryByLabelText("editor")).toBeNull());
    expect(mocks.setToast).toHaveBeenCalledWith({ type: "success", title: "planning.rich_text.saved" });
  });

  it("keeps the editor open when the save is refused", async () => {
    const onSave = vi.fn().mockRejectedValue(new Error("no"));
    render(
      <PlanningRichTextSection
        workspaceSlug="acme"
        editorId="x"
        title="Description"
        html="<p>Old</p>"
        emptyText="Nothing"
        canEdit
        onSave={onSave}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "planning.rich_text.edit" }));
    fireEvent.change(screen.getByLabelText("editor"), { target: { value: "New" } });
    fireEvent.click(screen.getByRole("button", { name: "planning.rich_text.save" }));
    await waitFor(() =>
      expect(mocks.setToast).toHaveBeenCalledWith(
        expect.objectContaining({ type: "error", title: "planning.rich_text.save_failed" })
      )
    );
    expect(screen.getByLabelText("editor")).toBeTruthy();
  });

  it("treats Plane's empty paragraph as empty", () => {
    expect(isEmptyHtml("<p></p>")).toBe(true);
    expect(isEmptyHtml("<p>&nbsp;</p>")).toBe(true);
    expect(isEmptyHtml(undefined)).toBe(true);
    expect(isEmptyHtml("<h3>Done</h3>")).toBe(false);
    // A mention alone has no text, but replacing it still loses what someone wrote.
    expect(
      isEmptyHtml('<p><mention-component entity_identifier="u-1" entity_name="user_mention"></mention-component></p>')
    ).toBe(false);
    expect(isEmptyHtml('<p><img src="x.png"></p>')).toBe(false);
  });
});
