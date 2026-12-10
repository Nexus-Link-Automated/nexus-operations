/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useCallback, useEffect, useState } from "react";
import { observer } from "mobx-react";
// plane imports
import { Button } from "@makeplane/propel/components/button";
import { ConfirmDialog } from "@plane/blocks/dialog";
import { setToast } from "@plane/blocks/toast";
import { useTranslation } from "@plane/i18n";
// components
import { planningErrorMessage } from "@/components/planning/helpers";
import { isEmptyHtml, PlanningRichTextSection } from "@/components/planning/rich-text-section";
// hooks
import { useRelease } from "@/hooks/store/use-release";

type Props = {
  workspaceSlug: string;
  releaseId: string;
  canEdit: boolean;
};

/**
 * The release's changelog: read, edited in the editor, or generated from the release's work items (grouped by state:
 * completed, in progress, planned, cancelled). Generating over a written changelog asks first, since it replaces it.
 */
export const ReleaseChangelog = observer(function ReleaseChangelog({ workspaceSlug, releaseId, canEdit }: Props) {
  const { t } = useTranslation();
  const { changelogMap, fetchChangelog, updateChangelog, generateChangelog } = useRelease();
  const [loadFailed, setLoadFailed] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [isGenerating, setIsGenerating] = useState(false);
  const changelog = changelogMap[releaseId];
  const html = changelog?.changelog.description_html;

  const load = useCallback(() => {
    setLoadFailed(false);
    fetchChangelog(workspaceSlug, releaseId).catch(() => setLoadFailed(true));
  }, [fetchChangelog, workspaceSlug, releaseId]);

  useEffect(() => {
    load();
  }, [load]);

  const generate = async () => {
    setIsGenerating(true);
    try {
      const draft = await generateChangelog(workspaceSlug, releaseId, true);
      setToast({
        type: "success",
        title: t("releases.changelog.generated", { count: draft.work_item_count }),
      });
      setConfirming(false);
    } catch (error) {
      setToast({
        type: "error",
        title: t("releases.changelog.generate_failed"),
        message: planningErrorMessage(t, error),
      });
    } finally {
      setIsGenerating(false);
    }
  };

  return (
    <>
      {loadFailed && (
        <div role="alert" className="flex items-center gap-3 text-body-xs-regular text-danger-primary">
          {t("releases.changelog.load_failed")}
          <Button variant="secondary" size="sm" stretch="auto" label={t("planning.retry")} onClick={load} />
        </div>
      )}
      {changelog && (
        <PlanningRichTextSection
          workspaceSlug={workspaceSlug}
          editorId={`release-${releaseId}-changelog`}
          title={t("releases.changelog.title")}
          html={html}
          emptyText={t("releases.changelog.empty")}
          canEdit={canEdit}
          onSave={(nextHtml, json) =>
            updateChangelog(workspaceSlug, releaseId, { description_html: nextHtml, description_json: json })
          }
          actions={
            <Button
              variant="secondary"
              size="sm"
              stretch="auto"
              loading={isGenerating}
              label={t("releases.changelog.generate")}
              onClick={() => (isEmptyHtml(html) ? void generate() : setConfirming(true))}
            />
          }
        />
      )}
      <ConfirmDialog
        isOpen={confirming}
        variant="primary"
        title={t("releases.changelog.replace_dialog.title")}
        content={t("releases.changelog.replace_dialog.description")}
        isSubmitting={isGenerating}
        primaryButtonText={{
          default: t("releases.changelog.replace_dialog.confirm"),
          loading: t("releases.changelog.generating"),
        }}
        secondaryButtonText={t("common.cancel")}
        handleClose={() => setConfirming(false)}
        handleSubmit={generate}
      />
    </>
  );
});
