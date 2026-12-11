/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router";
// plane imports
import { Button } from "@makeplane/propel/components/button";
import { useTranslation } from "@plane/i18n";
import { isSignedOut, portalErrorKey, portalRequestProblems, portalStatusKey } from "@plane/services";
import type { TPortalRequest } from "@plane/types";
import { renderFormattedDate } from "@plane/utils";
// components
import { usePortalContext } from "@/components/portal/portal-context";
import { fieldClass, StatusBadge } from "@/components/portal/status-badge";

/** Signed out: one field, and the same answer whatever address is typed. */
function SignIn() {
  const { t } = useTranslation();
  const { service, branding } = usePortalContext();
  const [email, setEmail] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "sent" | "failed">("idle");
  const [error, setError] = useState("");

  const submit = async () => {
    if (!/^[^\s@]+@[^\s@]+$/.test(email.trim())) {
      setError(t("portal.sign_in.email_invalid"));
      return;
    }
    setError("");
    setState("sending");
    try {
      await service.requestLink(email.trim());
      setState("sent");
    } catch (failure) {
      setState("failed");
      setError(
        (failure as { status?: number }).status === 429 ? t("portal.sign_in.too_many") : t("portal.sign_in.failed")
      );
    }
  };

  return (
    <section className="mx-auto flex max-w-md flex-col gap-4 rounded-lg border border-subtle bg-surface-1 p-6">
      <h1 className="text-h5-semibold text-primary">{t("portal.sign_in.title", { name: branding?.name ?? "" })}</h1>
      {state === "sent" ? (
        <p role="status" className="text-body-sm-regular text-secondary">
          {t("portal.sign_in.sent")}
        </p>
      ) : (
        <form
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <p className="text-body-sm-regular text-secondary">{t("portal.sign_in.description")}</p>
          <label className="flex flex-col gap-1 text-body-xs-medium text-secondary" htmlFor="portal-email">
            {t("portal.sign_in.email")}
            <input
              id="portal-email"
              type="email"
              autoComplete="email"
              required
              className={fieldClass}
              value={email}
              aria-invalid={!!error}
              aria-describedby={error ? "portal-email-error" : undefined}
              onChange={(event) => setEmail(event.target.value)}
            />
          </label>
          {error && (
            <p id="portal-email-error" role="alert" className="text-body-xs-regular text-danger-primary">
              {error}
            </p>
          )}
          <Button
            type="submit"
            variant="primary"
            size="md"
            stretch="auto"
            disabled={state === "sending"}
            label={t(state === "sending" ? "portal.sign_in.sending" : "portal.sign_in.submit")}
          />
        </form>
      )}
    </section>
  );
}

function NewRequest(props: { onCreated: (id: string) => void }) {
  const { t } = useTranslation();
  const { service, signedOut } = usePortalContext();
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");

  if (!open)
    return (
      <Button
        variant="primary"
        size="md"
        stretch="auto"
        label={t("portal.requests.new")}
        onClick={() => setOpen(true)}
      />
    );

  const submit = async () => {
    const found = portalRequestProblems(title, description);
    setProblems(found);
    if (Object.keys(found).length > 0) return;
    setSending(true);
    setError("");
    try {
      const created = await service.createRequest(title.trim(), description);
      props.onCreated(created.id);
    } catch (failure) {
      if (isSignedOut(failure)) signedOut();
      else {
        const key = portalErrorKey(failure);
        setError(key ? t(key) : (failure as Error).message || t("portal.requests.create_failed"));
      }
      setSending(false);
    }
  };

  return (
    <form
      className="flex flex-col gap-3 rounded-lg border border-subtle bg-surface-1 p-4"
      aria-label={t("portal.requests.new")}
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <label className="flex flex-col gap-1 text-body-xs-medium text-secondary" htmlFor="portal-request-title">
        {t("portal.requests.fields.title")}
        <input
          id="portal-request-title"
          className={fieldClass}
          maxLength={255}
          value={title}
          required
          aria-invalid={!!problems.title}
          aria-describedby={problems.title ? "portal-request-title-error" : undefined}
          onChange={(event) => setTitle(event.target.value)}
        />
      </label>
      {problems.title && (
        <p id="portal-request-title-error" role="alert" className="text-body-xs-regular text-danger-primary">
          {t(`portal.requests.problems.title_${problems.title}`)}
        </p>
      )}
      <label className="flex flex-col gap-1 text-body-xs-medium text-secondary" htmlFor="portal-request-description">
        {t("portal.requests.fields.description")}
        <textarea
          id="portal-request-description"
          rows={6}
          className={fieldClass}
          value={description}
          aria-invalid={!!problems.description}
          aria-describedby={problems.description ? "portal-request-description-error" : undefined}
          onChange={(event) => setDescription(event.target.value)}
        />
      </label>
      {problems.description && (
        <p id="portal-request-description-error" role="alert" className="text-body-xs-regular text-danger-primary">
          {t("portal.requests.problems.description_too_long")}
        </p>
      )}
      {error && (
        <p role="alert" className="text-body-xs-regular text-danger-primary">
          {error}
        </p>
      )}
      <div className="flex gap-2">
        <Button
          type="submit"
          variant="primary"
          size="md"
          stretch="auto"
          disabled={sending}
          label={t(sending ? "portal.requests.sending" : "portal.requests.submit")}
        />
        <Button
          variant="secondary"
          size="md"
          stretch="auto"
          label={t("portal.cancel")}
          onClick={() => setOpen(false)}
        />
      </div>
    </form>
  );
}

function RequestList() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { portalKey, service, signedOut } = usePortalContext();
  const [rows, setRows] = useState<TPortalRequest[] | null>(null);
  const [nextOffset, setNextOffset] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(
    (offset = 0) => {
      setFailed(false);
      service
        .requests(offset)
        .then((page) => {
          setRows((current) => (offset ? [...(current ?? []), ...page.results] : page.results));
          setNextOffset(page.next_offset);
          return page;
        })
        .catch((error) => (isSignedOut(error) ? signedOut() : setFailed(true)));
    },
    [service, signedOut]
  );

  useEffect(() => load(), [load]);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-h5-semibold text-primary">{t("portal.requests.title")}</h1>
      </div>
      <NewRequest onCreated={(id) => void navigate(`/portal/${portalKey}/requests/${id}`)} />
      {failed && (
        <div role="alert" className="flex items-center gap-3 text-body-xs-regular text-danger-primary">
          {t("portal.requests.load_failed")}
          <Button variant="secondary" size="sm" stretch="auto" label={t("portal.retry")} onClick={() => load()} />
        </div>
      )}
      {rows && rows.length === 0 && (
        <p className="rounded-lg border border-subtle bg-surface-1 px-4 py-10 text-center text-body-sm-regular text-tertiary">
          {t("portal.requests.empty")}
        </p>
      )}
      {rows && rows.length > 0 && (
        <ul className="flex flex-col divide-y divide-subtle rounded-lg border border-subtle bg-surface-1">
          {rows.map((row) => (
            <li key={row.id}>
              <Link
                to={`/portal/${portalKey}/requests/${row.id}`}
                className="flex items-center justify-between gap-3 px-4 py-3 hover:bg-layer-1"
              >
                <span className="flex min-w-0 flex-col">
                  <span className="truncate text-body-sm-medium text-primary">{row.title}</span>
                  <span className="text-caption-md-regular text-tertiary">
                    {t("portal.requests.opened_on", { date: renderFormattedDate(row.created_at) })}
                  </span>
                </span>
                <StatusBadge status={row.status} label={t(portalStatusKey(row.status))} />
              </Link>
            </li>
          ))}
        </ul>
      )}
      {nextOffset !== null && (
        <Button
          variant="secondary"
          size="md"
          stretch="auto"
          label={t("portal.requests.more")}
          onClick={() => load(nextOffset)}
        />
      )}
    </div>
  );
}

/** The portal's home: the sign-in form, or the signed-in contact's customer's requests. */
function PortalHomePage() {
  const { session } = usePortalContext();
  return session === "signed_in" ? <RequestList /> : <SignIn />;
}

export default PortalHomePage;
