/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useState } from "react";
import { observer } from "mobx-react";
// plane imports
import { Button } from "@makeplane/propel/components/button";
import {
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogHeading,
  DialogMain,
  DialogTitle,
} from "@makeplane/propel/components/dialog";
import { Icon } from "@makeplane/propel/components/icon";
import { IconButton } from "@makeplane/propel/components/icon-button";
import { InputField } from "@makeplane/propel/components/input-field";
import { DeleteOutline } from "@makeplane/propel/icons";
import { setToast } from "@plane/blocks/toast";
import { useTranslation } from "@plane/i18n";
// components
import { planningErrorMessage } from "@/components/planning/helpers";
// hooks
import { useRelease } from "@/hooks/store/use-release";

/** The colours a new label cycles through. */
export const LABEL_COLORS = ["#3f76ff", "#16a34a", "#f59e0b", "#dc2626", "#8b5cf6", "#0ea5e9", "#64748b"];

type Props = {
  workspaceSlug: string;
  /** Members and admins change the palette; guests only see it. */
  canEdit: boolean;
  onClose: () => void;
};

/**
 * The workspace's release labels (name and colour) and version tags (version and git tag). Members and admins add and
 * remove them; removing a label takes it off every release, removing a tag clears it from its releases.
 */
export const ReleaseLabelsTagsDialog = observer(function ReleaseLabelsTagsDialog(props: Props) {
  const { workspaceSlug, canEdit, onClose } = props;
  const { t } = useTranslation();
  const { labelsMap, tagsMap, fetchLabels, fetchTags, createLabel, removeLabel, createTag, removeTag } = useRelease();
  const labels = labelsMap[workspaceSlug];
  const tags = tagsMap[workspaceSlug];
  const [labelName, setLabelName] = useState("");
  const [labelColor, setLabelColor] = useState(LABEL_COLORS[0]);
  const [version, setVersion] = useState("");
  const [gitTag, setGitTag] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetchLabels(workspaceSlug).catch(() => undefined);
    fetchTags(workspaceSlug).catch(() => undefined);
  }, [fetchLabels, fetchTags, workspaceSlug]);

  const run = async (work: () => Promise<unknown>, successKey: string, failureKey: string) => {
    setBusy(true);
    try {
      await work();
      setToast({ type: "success", title: t(successKey) });
      return true;
    } catch (error) {
      setToast({ type: "error", title: t(failureKey), message: planningErrorMessage(t, error) });
      return false;
    } finally {
      setBusy(false);
    }
  };

  const addLabel = async () => {
    if (!labelName.trim()) return;
    const ok = await run(
      () => createLabel(workspaceSlug, { name: labelName.trim(), color: labelColor }),
      "releases.palette.toasts.label_added",
      "releases.palette.toasts.label_add_failed"
    );
    if (ok) {
      setLabelName("");
      setLabelColor(LABEL_COLORS[((labels?.length ?? 0) + 1) % LABEL_COLORS.length]);
    }
  };

  const addTag = async () => {
    if (!version.trim()) return;
    const ok = await run(
      () => createTag(workspaceSlug, { version: version.trim(), ...(gitTag.trim() ? { git_tag: gitTag.trim() } : {}) }),
      "releases.palette.toasts.tag_added",
      "releases.palette.toasts.tag_add_failed"
    );
    if (ok) {
      setVersion("");
      setGitTag("");
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent size="lg">
        <DialogMain>
          <DialogHeader>
            <DialogHeading>
              <DialogTitle>{t("releases.palette.title")}</DialogTitle>
            </DialogHeading>
          </DialogHeader>
          <DialogBody>
            <div className="flex flex-col gap-6">
              <section className="flex flex-col gap-2" aria-label={t("releases.palette.labels")}>
                <h4 className="text-body-sm-semibold text-primary">{t("releases.palette.labels")}</h4>
                {labels && labels.length === 0 && (
                  <p className="text-caption-md-regular text-tertiary">{t("releases.palette.no_labels")}</p>
                )}
                <ul className="flex flex-col gap-1">
                  {(labels ?? []).map((label) => (
                    <li key={label.id} className="flex items-center justify-between gap-2 rounded-md px-1 py-0.5">
                      <span className="flex items-center gap-2 text-body-xs-regular text-primary">
                        <span className="size-2.5 rounded-full" style={{ backgroundColor: label.color || "#9ca3af" }} />
                        {label.name}
                      </span>
                      {canEdit && (
                        <IconButton
                          variant="ghost"
                          size="sm"
                          icon={<Icon icon={DeleteOutline} />}
                          aria-label={t("releases.palette.remove_label_aria", { name: label.name })}
                          disabled={busy}
                          onClick={() =>
                            void run(
                              () => removeLabel(workspaceSlug, label.id),
                              "releases.palette.toasts.label_removed",
                              "releases.palette.toasts.label_remove_failed"
                            )
                          }
                        />
                      )}
                    </li>
                  ))}
                </ul>
                {canEdit && (
                  <form
                    className="flex flex-wrap items-end gap-2"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void addLabel();
                    }}
                  >
                    <div className="min-w-40 grow">
                      <InputField
                        id="release-label-name"
                        name="label-name"
                        size="md"
                        orientation="vertical"
                        aria-label={t("releases.palette.label_name")}
                        placeholder={t("releases.palette.label_name")}
                        maxLength={255}
                        value={labelName}
                        disabled={busy}
                        onChange={(event) => setLabelName(event.target.value)}
                      />
                    </div>
                    <div className="flex gap-1" role="radiogroup" aria-label={t("releases.palette.label_color")}>
                      {LABEL_COLORS.map((color) => (
                        <button
                          key={color}
                          type="button"
                          role="radio"
                          aria-checked={labelColor === color}
                          aria-label={color}
                          className="size-5 rounded-full border-2"
                          style={{
                            backgroundColor: color,
                            borderColor: labelColor === color ? "currentColor" : "transparent",
                          }}
                          onClick={() => setLabelColor(color)}
                        />
                      ))}
                    </div>
                    <Button
                      type="submit"
                      variant="secondary"
                      size="md"
                      stretch="auto"
                      disabled={busy || !labelName.trim()}
                      label={t("releases.palette.add_label")}
                    />
                  </form>
                )}
              </section>

              <section className="flex flex-col gap-2" aria-label={t("releases.palette.tags")}>
                <h4 className="text-body-sm-semibold text-primary">{t("releases.palette.tags")}</h4>
                {tags && tags.length === 0 && (
                  <p className="text-caption-md-regular text-tertiary">{t("releases.palette.no_tags")}</p>
                )}
                <ul className="flex flex-col gap-1">
                  {(tags ?? []).map((tag) => (
                    <li key={tag.id} className="flex items-center justify-between gap-2 rounded-md px-1 py-0.5">
                      <span className="text-body-xs-regular text-primary">
                        {tag.version}
                        {tag.git_tag && <span className="ml-2 text-tertiary">{tag.git_tag}</span>}
                      </span>
                      {canEdit && (
                        <IconButton
                          variant="ghost"
                          size="sm"
                          icon={<Icon icon={DeleteOutline} />}
                          aria-label={t("releases.palette.remove_tag_aria", { version: tag.version })}
                          disabled={busy}
                          onClick={() =>
                            void run(
                              () => removeTag(workspaceSlug, tag.id),
                              "releases.palette.toasts.tag_removed",
                              "releases.palette.toasts.tag_remove_failed"
                            )
                          }
                        />
                      )}
                    </li>
                  ))}
                </ul>
                {canEdit && (
                  <form
                    className="flex flex-wrap items-end gap-2"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void addTag();
                    }}
                  >
                    <div className="min-w-32 grow">
                      <InputField
                        id="release-tag-version"
                        name="tag-version"
                        size="md"
                        orientation="vertical"
                        aria-label={t("releases.palette.version")}
                        placeholder={t("releases.palette.version")}
                        maxLength={255}
                        value={version}
                        disabled={busy}
                        onChange={(event) => setVersion(event.target.value)}
                      />
                    </div>
                    <div className="min-w-32 grow">
                      <InputField
                        id="release-tag-git"
                        name="tag-git"
                        size="md"
                        orientation="vertical"
                        aria-label={t("releases.palette.git_tag")}
                        placeholder={t("releases.palette.git_tag")}
                        maxLength={255}
                        value={gitTag}
                        disabled={busy}
                        onChange={(event) => setGitTag(event.target.value)}
                      />
                    </div>
                    <Button
                      type="submit"
                      variant="secondary"
                      size="md"
                      stretch="auto"
                      disabled={busy || !version.trim()}
                      label={t("releases.palette.add_tag")}
                    />
                  </form>
                )}
              </section>
            </div>
          </DialogBody>
        </DialogMain>
        <DialogActions>
          <Button variant="secondary" size="md" stretch="auto" label={t("planning.close")} onClick={onClose} />
        </DialogActions>
      </DialogContent>
    </Dialog>
  );
});
