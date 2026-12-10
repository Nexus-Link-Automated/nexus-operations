/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useCallback, useEffect, useState } from "react";
import { Link, useParams } from "react-router";
// plane imports
import { Button } from "@makeplane/propel/components/button";
import { useTranslation } from "@plane/i18n";
import { PortalServiceError, isSignedOut, portalErrorKey, portalStatusKey } from "@plane/services";
import type { TPortalAttachment, TPortalComment, TPortalRequestDetail } from "@plane/types";

type TTranslate = (key: string, params?: Record<string, unknown>) => string;

/** A refused write in the portal's words (rate limit, storage down, offline), else the API's message, else `fallback`. */
const failureText = (t: TTranslate, failure: unknown, fallback: string): string => {
  const key = portalErrorKey(failure);
  if (key) return t(key);
  return failure instanceof PortalServiceError && failure.message ? failure.message : t(fallback);
};
import { renderFormattedDate, renderFormattedTime } from "@plane/utils";
// components
import { LogoSpinner } from "@/components/common/logo-spinner";
import { usePortalContext } from "@/components/portal/portal-context";
import { fieldClass, StatusBadge } from "@/components/portal/status-badge";

/** The API reduces this HTML to basic formatting (paragraphs, lists, emphasis, links) before it gets here. */
function PortalHtml(props: { html: string }) {
  return (
    <div
      className="prose-sm max-w-none text-body-sm-regular break-words text-primary prose"
      // Sanitised server-side by an allowlist (plane.portal.content); contacts write plain text only.
      dangerouslySetInnerHTML={{ __html: props.html }}
    />
  );
}

function CommentBox(props: { requestId: string; onAdded: (comment: TPortalComment) => void }) {
  const { t } = useTranslation();
  const { service, signedOut } = usePortalContext();
  const [body, setBody] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");

  const submit = async () => {
    if (!body.trim()) {
      setError(t("portal.comments.empty_body"));
      return;
    }
    setSending(true);
    setError("");
    try {
      props.onAdded(await service.addComment(props.requestId, body));
      setBody("");
    } catch (failure) {
      if (isSignedOut(failure)) signedOut();
      else setError(failureText(t, failure, "portal.comments.failed"));
    } finally {
      setSending(false);
    }
  };

  return (
    <form
      className="flex flex-col gap-2"
      aria-label={t("portal.comments.add")}
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <label className="sr-only" htmlFor="portal-comment">
        {t("portal.comments.add")}
      </label>
      <textarea
        id="portal-comment"
        rows={4}
        className={fieldClass}
        placeholder={t("portal.comments.placeholder")}
        value={body}
        maxLength={20000}
        aria-invalid={!!error}
        aria-describedby={error ? "portal-comment-error" : undefined}
        onChange={(event) => setBody(event.target.value)}
      />
      {error && (
        <p id="portal-comment-error" role="alert" className="text-body-xs-regular text-danger-primary">
          {error}
        </p>
      )}
      <div>
        <Button
          type="submit"
          variant="primary"
          size="md"
          stretch="auto"
          disabled={sending}
          label={t(sending ? "portal.comments.sending" : "portal.comments.send")}
        />
      </div>
    </form>
  );
}

const formatSize = (bytes: number) =>
  bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;

function Attachments(props: { requestId: string; canAdd: boolean }) {
  const { requestId, canAdd } = props;
  const { t } = useTranslation();
  const { service, signedOut } = usePortalContext();
  const [files, setFiles] = useState<TPortalAttachment[]>([]);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    service
      .attachments(requestId)
      .then(setFiles)
      .catch((failure) => (isSignedOut(failure) ? signedOut() : setError(t("portal.attachments.load_failed"))));
  }, [service, requestId, signedOut, t]);

  const download = async (attachmentId: string) => {
    setError("");
    try {
      await service.checkAttachment(requestId, attachmentId);
      window.location.assign(service.attachmentUrl(requestId, attachmentId));
    } catch (failure) {
      if (isSignedOut(failure)) signedOut();
      else setError(failureText(t, failure, "portal.attachments.download_failed"));
    }
  };

  const attach = async (file: File | undefined) => {
    if (!file) return;
    setUploading(true);
    setError("");
    try {
      const added = await service.addAttachment(requestId, file);
      setFiles((rows) => [...rows, added]);
    } catch (failure) {
      if (isSignedOut(failure)) signedOut();
      else setError(failureText(t, failure, "portal.attachments.failed"));
    } finally {
      setUploading(false);
    }
  };

  if (files.length === 0 && !canAdd && !error) return null;
  return (
    <section className="flex flex-col gap-2" aria-label={t("portal.attachments.title")}>
      <h2 className="text-body-md-semibold text-primary">{t("portal.attachments.title")}</h2>
      {files.length > 0 && (
        <ul className="flex flex-col gap-1">
          {files.map((file) => (
            <li key={file.id} className="flex items-center justify-between gap-3 text-body-sm-regular">
              <a
                href={service.attachmentUrl(requestId, file.id)}
                className="truncate text-accent-primary hover:underline"
                title={file.name}
                onClick={(event) => {
                  // Check first, so a storage outage or an ended session shows here instead of an error page.
                  event.preventDefault();
                  void download(file.id);
                }}
              >
                {file.name}
              </a>
              <span className="shrink-0 text-caption-md-regular text-tertiary">
                {formatSize(file.size)} · {file.mine ? t("portal.comments.you") : file.author_name}
              </span>
            </li>
          ))}
        </ul>
      )}
      {canAdd && (
        <label className="flex w-fit cursor-pointer items-center gap-2 rounded-sm text-body-xs-medium text-accent-primary focus-within:ring-2 focus-within:ring-accent-strong">
          <input
            type="file"
            className="sr-only"
            disabled={uploading}
            onChange={(event) => {
              void attach(event.target.files?.[0]);
              event.target.value = "";
            }}
          />
          {t(uploading ? "portal.attachments.uploading" : "portal.attachments.add")}
        </label>
      )}
      {error && (
        <p role="alert" className="text-body-xs-regular text-danger-primary">
          {error}
        </p>
      )}
    </section>
  );
}

/** One request: its title, status, description, files and the conversation with the team. */
function PortalRequestPage() {
  const { requestId = "" } = useParams();
  const { t } = useTranslation();
  const { portalKey, service, session, signedOut } = usePortalContext();
  const [request, setRequest] = useState<TPortalRequestDetail | null>(null);
  const [comments, setComments] = useState<TPortalComment[]>([]);
  const [state, setState] = useState<"loading" | "ready" | "missing" | "failed">("loading");

  const load = useCallback(() => {
    setState("loading");
    Promise.all([service.getRequest(requestId), service.comments(requestId)])
      .then(([detail, rows]) => {
        setRequest(detail);
        setComments(rows);
        setState("ready");
        return detail;
      })
      .catch((error) => {
        if (isSignedOut(error)) signedOut();
        else setState(error instanceof PortalServiceError && error.status === 404 ? "missing" : "failed");
      });
  }, [service, requestId, signedOut]);

  useEffect(() => {
    if (session === "signed_in") load();
  }, [session, load]);

  const back = (
    <Link to={`/portal/${portalKey}`} className="text-body-xs-medium text-accent-primary hover:underline">
      {t("portal.requests.back")}
    </Link>
  );

  if (session !== "signed_in")
    return (
      <div className="flex flex-col items-center gap-3 py-12 text-center">
        <p className="text-body-sm-regular text-secondary">{t("portal.sign_in.needed")}</p>
        <Link to={`/portal/${portalKey}`} className="text-body-sm-medium text-accent-primary hover:underline">
          {t("portal.sign_in.submit")}
        </Link>
      </div>
    );
  if (state === "loading")
    return (
      <div className="flex justify-center py-12" aria-busy="true">
        <LogoSpinner />
      </div>
    );
  if (state !== "ready" || !request)
    return (
      <div className="flex flex-col items-start gap-3">
        {back}
        <p role="alert" className="text-body-sm-regular text-secondary">
          {t(state === "missing" ? "portal.requests.not_found" : "portal.requests.load_failed")}
        </p>
        {state === "failed" && (
          <Button variant="secondary" size="sm" stretch="auto" label={t("portal.retry")} onClick={load} />
        )}
      </div>
    );

  return (
    <article className="flex flex-col gap-6">
      {back}
      <header className="flex flex-col gap-2">
        <div className="flex items-start justify-between gap-3">
          <h1 className="text-h5-semibold break-words text-primary">{request.title}</h1>
          <StatusBadge status={request.status} label={t(portalStatusKey(request.status))} />
        </div>
        <span className="text-caption-md-regular text-tertiary">
          {t("portal.requests.opened_on", { date: renderFormattedDate(request.created_at) })}
        </span>
      </header>
      {request.description_html && request.description_html !== "<p></p>" && (
        <section className="rounded-lg border border-subtle bg-surface-1 p-4">
          <PortalHtml html={request.description_html} />
        </section>
      )}
      <Attachments requestId={request.id} canAdd={request.can_comment} />
      <section className="flex flex-col gap-3" aria-label={t("portal.comments.title")}>
        <h2 className="text-body-md-semibold text-primary">{t("portal.comments.title")}</h2>
        {comments.length === 0 && <p className="text-body-sm-regular text-tertiary">{t("portal.comments.none")}</p>}
        <ol className="flex flex-col gap-3">
          {comments.map((comment) => (
            <li
              key={comment.id}
              className={`rounded-lg border border-subtle p-3 ${comment.from_customer ? "bg-surface-1" : "bg-layer-1"}`}
            >
              <div className="mb-1 flex items-center justify-between gap-2 text-caption-md-regular text-tertiary">
                <span className="text-body-xs-medium text-primary">
                  {comment.mine ? t("portal.comments.you") : comment.author_name}
                </span>
                <time dateTime={comment.created_at}>
                  {renderFormattedDate(comment.created_at)} {renderFormattedTime(comment.created_at)}
                </time>
              </div>
              <PortalHtml html={comment.body_html} />
            </li>
          ))}
        </ol>
        {request.can_comment ? (
          <CommentBox requestId={request.id} onAdded={(comment) => setComments((rows) => [...rows, comment])} />
        ) : (
          <p className="rounded-md bg-layer-1 px-3 py-2 text-body-xs-regular text-secondary">
            {t("portal.comments.not_yet")}
          </p>
        )}
      </section>
    </article>
  );
}

export default PortalRequestPage;
