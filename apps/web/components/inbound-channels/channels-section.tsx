/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useCallback, useEffect, useState } from "react";
import { observer } from "mobx-react";
import { Badge } from "@makeplane/propel/components/badge";
import { Button } from "@makeplane/propel/components/button";
import {
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogHeading,
  DialogMain,
  DialogTitle,
} from "@makeplane/propel/components/dialog";
import { ConfirmDialog } from "@plane/blocks/dialog";
import { setToast } from "@plane/blocks/toast";
import { useTranslation } from "@plane/i18n";
import { InboundServiceError } from "@plane/services";
import type { TInboundChannel, TInboundChannelKind, TInboundMessage } from "@plane/types";
import { copyTextToClipboard, renderFormattedDate } from "@plane/utils";
// hooks
import { useInboundChannel } from "@/hooks/store/use-inbound-channel";
// local imports
import { ChannelDialog } from "./channel-dialog";
import { CHANNEL_KINDS, formUrl, inboundErrorMessage, webhookBasicAuthUrl, webhookUrl } from "./helpers";

type Props = {
  workspaceSlug: string;
  projectId: string;
  /** Intake is on for the project: channels can only be added then. */
  intakeEnabled: boolean;
};

type TDialog =
  | { type: "add"; kind: TInboundChannelKind }
  | { type: "edit"; channel: TInboundChannel }
  | { type: "remove"; channel: TInboundChannel }
  | { type: "rotate"; channel: TInboundChannel }
  | { type: "token"; channel: TInboundChannel; token: string }
  | null;

function CopyRow({ label, value }: { label: string; value: string }) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-1">
      <span className="text-body-xs-medium text-secondary">{label}</span>
      <div className="flex items-center gap-2 rounded-md border border-subtle bg-layer-1 py-1.5 pr-1.5 pl-3">
        <code className="font-mono min-w-0 flex-1 text-body-xs-regular break-all text-primary">{value}</code>
        <Button
          stretch="auto"
          variant="ghost"
          size="sm"
          label={t("intake_channels.copy")}
          onClick={() =>
            void copyTextToClipboard(value).then(() =>
              setToast({ type: "success", title: t("intake_channels.copied") })
            )
          }
        />
      </div>
    </div>
  );
}

function MessagesLog({ messages }: { messages: TInboundMessage[] }) {
  const { t } = useTranslation();
  if (messages.length === 0)
    return <p className="text-body-xs-regular text-tertiary">{t("intake_channels.messages.empty")}</p>;
  return (
    <ul className="flex flex-col divide-y divide-subtle" data-testid="inbound-messages">
      {messages.map((message) => (
        <li key={message.id} className="flex flex-wrap items-center gap-2 py-1.5 text-body-xs-regular">
          <span className="text-tertiary">{renderFormattedDate(message.created_at, "MMM d, h:mma")}</span>
          <span className="text-primary">{message.sender_email || "-"}</span>
          <span className="min-w-0 flex-1 truncate text-secondary">{message.subject}</span>
          <Badge
            variant={message.result === "failed" ? "danger" : message.result === "created" ? "success" : "neutral"}
            size="sm"
            label={t(`intake_channels.results.${message.result}`)}
          />
          {message.customer_match && message.customer_match !== "none" && (
            <span className="text-tertiary">{t(`intake_channels.customer_match.${message.customer_match}`)}</span>
          )}
        </li>
      ))}
    </ul>
  );
}

const ChannelItem = observer(function ChannelItem({
  workspaceSlug,
  projectId,
  channel,
  onDialog,
}: {
  workspaceSlug: string;
  projectId: string;
  channel: TInboundChannel;
  onDialog: (dialog: TDialog) => void;
}) {
  const { t } = useTranslation();
  const { updateChannel, testConnection, pollNow, fetchMessages } = useInboundChannel();
  const [busy, setBusy] = useState(false);
  const [messages, setMessages] = useState<TInboundMessage[] | null>(null);

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    try {
      await work();
    } catch (error) {
      setToast({ type: "error", title: t("intake_channels.toasts.failed"), message: inboundErrorMessage(t, error) });
    } finally {
      setBusy(false);
    }
  };

  const status = !channel.is_enabled ? "disabled" : channel.status;
  return (
    <li data-testid="inbound-channel" className="flex flex-col gap-2 rounded-lg border border-subtle bg-surface-1 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-body-sm-medium text-primary">{channel.name}</span>
        <Badge variant="neutral" size="sm" label={t(`intake_channels.kinds.${channel.kind}`)} />
        {/* A form has no connection to be healthy or failing: only whether it is on. */}
        {(channel.kind !== "form" || status === "disabled") && (
          <Badge
            variant={status === "error" ? "danger" : status === "ok" ? "success" : "neutral"}
            size="sm"
            label={t(`intake_channels.status.${status}`)}
          />
        )}
        {channel.auto_apply_suggestions && channel.ai_triage && (
          <Badge variant="neutral" size="sm" label={t("intake_channels.auto_apply_badge")} />
        )}
      </div>
      {channel.kind === "imap" && (
        <p className="text-body-xs-regular text-tertiary">
          {channel.imap_username} @ {channel.imap_host}:{channel.imap_port} · {channel.imap_folder}
        </p>
      )}
      {channel.kind === "webhook" && (
        <CopyRow label={t("intake_channels.webhook_address")} value={webhookUrl(channel)} />
      )}
      {channel.kind === "form" && channel.form_anchor && (
        <CopyRow label={t("intake_channels.form_url")} value={formUrl(channel.form_anchor)} />
      )}
      {channel.is_enabled && channel.status === "error" && channel.last_error && (
        <div className="flex flex-col gap-0.5" data-testid="channel-error">
          <p role="alert" className="text-body-xs-regular text-danger-primary">
            {t("intake_channels.last_error", {
              error: channel.last_error,
              count: channel.consecutive_failures,
            })}
          </p>
          {/* After failures the mailbox is read less often (backing off up to 6 hours): say when the next try is. */}
          {channel.kind === "imap" && channel.next_poll_at && (
            <p className="text-body-xs-regular text-tertiary">
              {t("intake_channels.next_try", { time: renderFormattedDate(channel.next_poll_at, "MMM d, h:mma") })}
            </p>
          )}
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          stretch="auto"
          variant="secondary"
          size="sm"
          label={t("intake_channels.actions.edit")}
          disabled={busy}
          onClick={() => onDialog({ type: "edit", channel })}
        />
        <Button
          stretch="auto"
          variant="secondary"
          size="sm"
          label={channel.is_enabled ? t("intake_channels.actions.disable") : t("intake_channels.actions.enable")}
          disabled={busy}
          onClick={() =>
            void run(async () => {
              await updateChannel(workspaceSlug, projectId, channel.id, { is_enabled: !channel.is_enabled });
            })
          }
        />
        {channel.kind === "imap" && (
          <>
            <Button
              stretch="auto"
              variant="secondary"
              size="sm"
              label={t("intake_channels.actions.test")}
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  const result = await testConnection(workspaceSlug, projectId, channel.id);
                  setToast(
                    result.ok
                      ? {
                          type: "success",
                          title: t("intake_channels.toasts.test_ok", { count: result.unseen ?? 0 }),
                        }
                      : { type: "error", title: t("intake_channels.toasts.test_failed"), message: result.error }
                  );
                })
              }
            />
            <Button
              stretch="auto"
              variant="secondary"
              size="sm"
              label={t("intake_channels.actions.poll")}
              disabled={busy || !channel.is_enabled}
              onClick={() =>
                void run(async () => {
                  await pollNow(workspaceSlug, projectId, channel.id);
                  setToast({ type: "success", title: t("intake_channels.toasts.poll_queued") });
                })
              }
            />
          </>
        )}
        {(channel.kind === "webhook" || channel.kind === "form") && (
          <Button
            stretch="auto"
            variant="secondary"
            size="sm"
            label={t(`intake_channels.actions.rotate_${channel.kind}`)}
            disabled={busy}
            // The old token or address stops working at once: asked first.
            onClick={() => onDialog({ type: "rotate", channel })}
          />
        )}
        {channel.kind !== "form" && (
          <Button
            stretch="auto"
            variant="ghost"
            size="sm"
            label={messages ? t("intake_channels.actions.hide_messages") : t("intake_channels.actions.messages")}
            disabled={busy}
            onClick={() =>
              messages
                ? setMessages(null)
                : void run(async () => {
                    setMessages((await fetchMessages(workspaceSlug, projectId, channel.id)).results);
                  })
            }
          />
        )}
        <Button
          stretch="auto"
          variant="ghost"
          size="sm"
          label={t("intake_channels.actions.remove")}
          disabled={busy}
          onClick={() => onDialog({ type: "remove", channel })}
        />
      </div>
      {messages && <MessagesLog messages={messages} />}
    </li>
  );
});

/**
 * Project settings → Intake → Channels: email by IMAP or an inbound webhook, and public web forms, each turning what
 * arrives into intake items. Project admins only (the API refuses everyone else with 403).
 */
export const InboundChannelsSection = observer(function InboundChannelsSection({
  workspaceSlug,
  projectId,
  intakeEnabled,
}: Props) {
  const { t } = useTranslation();
  const { getChannels, fetchChannels, createChannel, updateChannel, removeChannel, rotateChannel } =
    useInboundChannel();
  const [loadError, setLoadError] = useState<"forbidden" | "failed" | null>(null);
  const [dialog, setDialog] = useState<TDialog>(null);
  const [isRemoving, setIsRemoving] = useState(false);
  const [isRotating, setIsRotating] = useState(false);
  const channels = getChannels(projectId);

  const load = useCallback(() => {
    fetchChannels(workspaceSlug, projectId)
      .then(() => setLoadError(null))
      .catch((error: unknown) =>
        setLoadError(error instanceof InboundServiceError && error.status === 403 ? "forbidden" : "failed")
      );
  }, [fetchChannels, workspaceSlug, projectId]);

  useEffect(() => {
    load();
  }, [load]);

  if (loadError === "forbidden") return null;
  const aiAvailable = channels?.some((channel) => channel.ai_available) ?? false;

  return (
    <section className="flex flex-col gap-4" data-testid="inbound-channels">
      <div className="flex flex-col gap-1">
        <h3 className="text-h6-semibold text-primary">{t("intake_channels.title")}</h3>
        <p className="text-body-xs-regular text-tertiary">{t("intake_channels.description")}</p>
        {channels && channels.length > 0 && !aiAvailable && (
          <p className="text-body-xs-regular text-tertiary">{t("intake_channels.ai_unavailable")}</p>
        )}
      </div>
      {loadError === "failed" && (
        <p role="alert" className="text-body-xs-regular text-danger-primary">
          {t("intake_channels.load_failed")}
        </p>
      )}
      {!intakeEnabled ? (
        <p className="text-body-xs-regular text-tertiary">{t("intake_channels.intake_off")}</p>
      ) : (
        <div className="flex flex-wrap gap-2">
          {CHANNEL_KINDS.map((kind) => (
            <Button
              stretch="auto"
              key={kind}
              variant="secondary"
              size="sm"
              label={t(`intake_channels.add.${kind}`)}
              disabled={!channels}
              onClick={() => setDialog({ type: "add", kind })}
            />
          ))}
        </div>
      )}
      {channels && channels.length === 0 && (
        <p className="rounded-lg border border-subtle bg-surface-1 py-8 text-center text-body-sm-regular text-tertiary">
          {t("intake_channels.empty")}
        </p>
      )}
      {channels && channels.length > 0 && (
        <ul className="flex flex-col gap-3">
          {channels.map((channel) => (
            <ChannelItem
              key={channel.id}
              workspaceSlug={workspaceSlug}
              projectId={projectId}
              channel={channel}
              onDialog={setDialog}
            />
          ))}
        </ul>
      )}
      {dialog?.type === "add" && (
        <ChannelDialog
          kind={dialog.kind}
          onSave={async (input) => {
            const created = await createChannel(workspaceSlug, projectId, input);
            if (created.token) setDialog({ type: "token", channel: created, token: created.token });
          }}
          onClose={() => setDialog((current) => (current?.type === "add" ? null : current))}
        />
      )}
      {dialog?.type === "edit" && (
        <ChannelDialog
          kind={dialog.channel.kind}
          channel={dialog.channel}
          onSave={(input) => updateChannel(workspaceSlug, projectId, dialog.channel.id, input)}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.type === "token" && (
        <Dialog open disablePointerDismissal onOpenChange={(open) => !open && setDialog(null)}>
          <DialogContent size="md">
            <DialogMain>
              <DialogHeader>
                <DialogHeading>
                  <DialogTitle>{t("intake_channels.token_dialog.title", { name: dialog.channel.name })}</DialogTitle>
                  <DialogDescription>{t("intake_channels.token_dialog.description")}</DialogDescription>
                </DialogHeading>
              </DialogHeader>
              <DialogBody>
                <div className="flex flex-col gap-3" data-testid="token-dialog">
                  {/* Recommended: the token as the basic-auth password, out of access logs. The path form is the fallback. */}
                  <div className="flex flex-col gap-1" data-testid="token-basic-url">
                    <CopyRow
                      label={t("intake_channels.token_dialog.basic_url")}
                      value={webhookBasicAuthUrl(dialog.channel, dialog.token)}
                    />
                    <span className="text-body-xs-regular text-tertiary">
                      {t("intake_channels.token_dialog.basic_hint")}
                    </span>
                  </div>
                  <CopyRow
                    label={t("intake_channels.token_dialog.path_url")}
                    value={webhookUrl(dialog.channel, dialog.token)}
                  />
                  <CopyRow label={t("intake_channels.token_dialog.token")} value={dialog.token} />
                </div>
              </DialogBody>
            </DialogMain>
            <DialogActions>
              <Button
                variant="primary"
                size="md"
                stretch="auto"
                label={t("intake_channels.token_dialog.done")}
                onClick={() => setDialog(null)}
              />
            </DialogActions>
          </DialogContent>
        </Dialog>
      )}
      <ConfirmDialog
        isOpen={dialog?.type === "rotate"}
        variant="danger"
        title={t(`intake_channels.rotate_dialog.title_${dialog?.type === "rotate" ? dialog.channel.kind : "webhook"}`, {
          name: dialog?.type === "rotate" ? dialog.channel.name : "",
        })}
        content={t(
          `intake_channels.rotate_dialog.description_${dialog?.type === "rotate" ? dialog.channel.kind : "webhook"}`
        )}
        isSubmitting={isRotating}
        primaryButtonText={{
          default: t("intake_channels.rotate_dialog.confirm"),
          loading: t("intake_channels.rotate_dialog.confirming"),
        }}
        secondaryButtonText={t("common.cancel")}
        handleClose={() => setDialog(null)}
        handleSubmit={async () => {
          if (dialog?.type !== "rotate") return;
          setIsRotating(true);
          try {
            const rotated = await rotateChannel(workspaceSlug, projectId, dialog.channel.id);
            if (rotated.token) setDialog({ type: "token", channel: rotated, token: rotated.token });
            else {
              setToast({ type: "success", title: t("intake_channels.toasts.rotated") });
              setDialog(null);
            }
          } catch (error) {
            setToast({
              type: "error",
              title: t("intake_channels.toasts.failed"),
              message: inboundErrorMessage(t, error),
            });
          } finally {
            setIsRotating(false);
          }
        }}
      />
      <ConfirmDialog
        isOpen={dialog?.type === "remove"}
        variant="danger"
        title={t("intake_channels.remove_dialog.title", {
          name: dialog?.type === "remove" ? dialog.channel.name : "",
        })}
        content={t("intake_channels.remove_dialog.description")}
        isSubmitting={isRemoving}
        primaryButtonText={{
          default: t("intake_channels.remove_dialog.confirm"),
          loading: t("intake_channels.remove_dialog.confirming"),
        }}
        secondaryButtonText={t("common.cancel")}
        handleClose={() => setDialog(null)}
        handleSubmit={async () => {
          if (dialog?.type !== "remove") return;
          setIsRemoving(true);
          try {
            await removeChannel(workspaceSlug, projectId, dialog.channel.id);
            setToast({ type: "success", title: t("intake_channels.toasts.removed") });
            setDialog(null);
          } catch (error) {
            setToast({
              type: "error",
              title: t("intake_channels.toasts.failed"),
              message: inboundErrorMessage(t, error),
            });
          } finally {
            setIsRemoving(false);
          }
        }}
      />
    </section>
  );
});
