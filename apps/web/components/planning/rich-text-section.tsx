/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useState } from "react";
import { observer } from "mobx-react";
// plane imports
import { Button } from "@makeplane/propel/components/button";
import { setToast } from "@plane/blocks/toast";
import { useTranslation } from "@plane/i18n";
// components
import { RichTextEditor } from "@/components/editor/rich-text";
// hooks
import { useWorkspace } from "@/hooks/store/use-workspace";
// services
import { WorkspaceService } from "@/services/workspace.service";
// local imports
import { planningErrorMessage } from "./helpers";

const workspaceService = new WorkspaceService();

/** Nodes that carry content without any text: a mention, an image. */
const CONTENT_WITHOUT_TEXT = /<(mention-component|img|image-component)\b/i;

/**
 * True when the HTML has no content (Plane stores an empty description as `<p></p>`): no text, and no mention or
 * image, which hold no text of their own but are still something written.
 */
export const isEmptyHtml = (html: string | null | undefined) =>
  !html ||
  (!CONTENT_WITHOUT_TEXT.test(html) &&
    html
      .replace(/<[^>]*>/g, "")
      .replace(/&nbsp;/g, " ")
      .trim() === "");

type Props = {
  workspaceSlug: string;
  /** Unique per page: the editor's id. */
  editorId: string;
  title: string;
  html: string | undefined;
  emptyText: string;
  canEdit: boolean;
  onSave: (html: string, json: Record<string, unknown>) => Promise<unknown>;
  /** Extra buttons beside Edit (the changelog's Generate). */
  actions?: React.ReactNode;
};

/**
 * A rich text field (a description, a changelog) shown read-only, with an Edit button for those who may change it.
 * Editing uses Plane's editor without images, since these documents have no asset storage.
 */
export const PlanningRichTextSection = observer(function PlanningRichTextSection(props: Props) {
  const { workspaceSlug, editorId, title, html, emptyText, canEdit, onSave, actions } = props;
  const { t } = useTranslation();
  const { getWorkspaceBySlug } = useWorkspace();
  const workspaceId = getWorkspaceBySlug(workspaceSlug)?.id ?? "";
  const [isEditing, setIsEditing] = useState(false);
  const [draft, setDraft] = useState<{ html: string; json: Record<string, unknown> } | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const save = async () => {
    if (!draft) {
      setIsEditing(false);
      return;
    }
    setIsSaving(true);
    try {
      await onSave(draft.html, draft.json);
      setToast({ type: "success", title: t("planning.rich_text.saved") });
      setIsEditing(false);
      setDraft(null);
    } catch (error) {
      setToast({ type: "error", title: t("planning.rich_text.save_failed"), message: planningErrorMessage(t, error) });
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <section className="flex flex-col gap-2" aria-label={title}>
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-body-md-semibold text-primary">{title}</h3>
        {canEdit && !isEditing && (
          <div className="flex gap-2">
            {actions}
            <Button
              variant="secondary"
              size="sm"
              stretch="auto"
              label={t("planning.rich_text.edit")}
              onClick={() => setIsEditing(true)}
            />
          </div>
        )}
      </div>
      {isEditing ? (
        <div className="flex flex-col gap-2">
          <div className="rounded-md border border-subtle">
            <RichTextEditor
              editable
              id={`${editorId}-edit`}
              initialValue={html ?? "<p></p>"}
              workspaceSlug={workspaceSlug}
              workspaceId={workspaceId}
              disabledExtensions={["image"]}
              containerClassName="min-h-[120px] pt-2"
              onChange={(json: object, nextHtml: string) =>
                setDraft({ html: nextHtml, json: json as Record<string, unknown> })
              }
              searchMentionCallback={async (payload) => await workspaceService.searchEntity(workspaceSlug, payload)}
              uploadFile={async () => {
                throw new Error("Images are not supported here.");
              }}
              duplicateFile={async () => {
                throw new Error("Images are not supported here.");
              }}
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button
              variant="secondary"
              size="sm"
              stretch="auto"
              label={t("common.cancel")}
              disabled={isSaving}
              onClick={() => {
                setIsEditing(false);
                setDraft(null);
              }}
            />
            <Button
              variant="primary"
              size="sm"
              stretch="auto"
              loading={isSaving}
              label={t(isSaving ? "planning.rich_text.saving" : "planning.rich_text.save")}
              onClick={() => void save()}
            />
          </div>
        </div>
      ) : isEmptyHtml(html) ? (
        <p className="text-body-sm-regular text-tertiary">{emptyText}</p>
      ) : (
        <RichTextEditor
          editable={false}
          // A new id per content, so a saved or generated text replaces what the read-only editor shows.
          key={html}
          id={`${editorId}-view`}
          initialValue={html ?? ""}
          workspaceSlug={workspaceSlug}
          workspaceId={workspaceId}
          containerClassName="!px-0 !pb-0 !pl-0 border-none"
        />
      )}
    </section>
  );
});
