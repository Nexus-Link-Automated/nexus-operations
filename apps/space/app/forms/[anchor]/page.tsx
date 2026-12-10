/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useState } from "react";
import { useParams } from "react-router";
// plane imports
import { useTranslation } from "@plane/i18n";
import { InboundServiceError, PublicFormService, publicFormAnswerProblems, publicFormProblem } from "@plane/services";
import type { TPublicFormProblem } from "@plane/services";
import type { TPublicForm } from "@plane/types";
// components
import { LogoSpinner } from "@/components/common/logo-spinner";

const formService = new PublicFormService();

const inputClass =
  "w-full rounded-md border border-subtle bg-surface-1 px-3 py-2 text-body-sm-regular text-primary outline-none focus:border-accent-strong aria-[invalid=true]:border-danger-strong";

type TState = "loading" | "ready" | "missing" | "load_failed" | "sending" | "sent";

/**
 * A project's public intake form. No sign-in; the page shows only the form's own title, description and fields, all
 * as text. The hidden field and the load-time token are the spam checks; the server decides.
 *
 * Fetched in the browser, not by a loader: the load-time token must be signed when the visitor opens the form.
 */
function PublicIntakeFormPage() {
  const { anchor = "" } = useParams();
  const { t } = useTranslation();
  const [form, setForm] = useState<TPublicForm | null>(null);
  const [state, setState] = useState<TState>("loading");
  const [values, setValues] = useState<Record<string, string | boolean>>({});
  const [trap, setTrap] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState("");

  const load = () => {
    setState("loading");
    formService
      .retrieve(anchor)
      .then((data) => {
        setForm(data);
        setValues({});
        setErrors({});
        setMessage("");
        setState("ready");
      })
      .catch((error: unknown) => setState(publicFormProblem(error) === "closed" ? "missing" : "load_failed"));
  };

  useEffect(load, [anchor]);

  if (state === "loading")
    return (
      <main className="flex min-h-screen items-center justify-center bg-surface-2 p-6" aria-busy="true">
        <LogoSpinner />
        <span className="sr-only" role="status">
          {t("public_intake_form.loading")}
        </span>
      </main>
    );
  if (state === "missing" || state === "load_failed" || !form)
    return (
      <main className="flex min-h-screen flex-col items-center justify-center gap-3 bg-surface-2 p-6">
        <p className="text-body-sm-regular text-secondary" role="alert">
          {t(state === "load_failed" ? "public_intake_form.load_failed" : "public_intake_form.not_found")}
        </p>
        {state === "load_failed" && (
          <button type="button" className="text-body-sm-medium text-accent-primary" onClick={load}>
            {t("public_intake_form.retry")}
          </button>
        )}
      </main>
    );

  const fieldIds = new Set(form.fields.map((field) => field.id));
  // Focus the first field with a problem, so keyboard and screen reader users land on it.
  const focusFirstError = (problems: Record<string, string>) => {
    const first = form.fields.find((field) => problems[field.id]);
    if (first) requestAnimationFrame(() => document.getElementById(`field-${first.id}`)?.focus());
  };

  /** A new load-time token for the same page, keeping what the visitor typed (for fields the form still has). */
  const refreshToken = async () => {
    const fresh = await formService.retrieve(anchor);
    const kept = new Set(fresh.fields.map((field) => field.id));
    setForm(fresh);
    setValues((current) => Object.fromEntries(Object.entries(current).filter(([key]) => kept.has(key))));
  };

  const problemMessage = (problem: TPublicFormProblem, refusal: InboundServiceError | null) => {
    if (problem === "failed") return refusal?.reason || t("public_intake_form.failed");
    return t(`public_intake_form.problems.${problem}`);
  };

  const submit = async () => {
    const local = publicFormAnswerProblems(form.fields, values);
    if (Object.keys(local).length > 0) {
      const texts = Object.fromEntries(
        Object.entries(local).map(([key, problem]) => [key, t(`public_intake_form.answer_problems.${problem}`)])
      );
      setErrors(texts);
      setMessage(t("public_intake_form.problems.invalid"));
      focusFirstError(texts);
      return;
    }
    setState("sending");
    setErrors({});
    setMessage("");
    try {
      const answer = await formService.submit(anchor, { token: form.token, values, [form.honeypot]: trap });
      setMessage(answer.message || form.success_message);
      setState("sent");
    } catch (error) {
      const refusal = error instanceof InboundServiceError ? error : null;
      let problem = publicFormProblem(error);
      const fieldErrors = Object.fromEntries(
        Object.entries(refusal?.fieldErrors ?? {}).map(([key, value]) => [key, String(value)])
      );
      // The form changed since it was opened (a field was removed): load it again, keeping the answers.
      if (problem === "invalid" && Object.keys(fieldErrors).some((key) => !fieldIds.has(key))) problem = "expired";
      if (problem === "closed") {
        setState("missing");
        return;
      }
      if (problem === "expired") {
        try {
          await refreshToken();
        } catch (reloadError) {
          setState(publicFormProblem(reloadError) === "closed" ? "missing" : "ready");
          setMessage(t("public_intake_form.failed"));
          return;
        }
      }
      setErrors(problem === "invalid" ? fieldErrors : {});
      setMessage(problemMessage(problem, refusal));
      setState("ready");
      if (problem === "invalid") focusFirstError(fieldErrors);
    }
  };

  return (
    <main className="flex min-h-screen justify-center bg-surface-2 px-4 py-10">
      <div className="shadow-sm flex w-full max-w-xl flex-col gap-6 rounded-xl border border-subtle bg-surface-1 p-6">
        <header className="flex flex-col gap-2">
          {/* Title, description, labels and options are the admin's text: rendered as text, never as HTML. */}
          <h1 className="text-h4-semibold text-primary">{form.title}</h1>
          {form.description && (
            <p className="text-body-sm-regular whitespace-pre-line text-secondary">{form.description}</p>
          )}
        </header>
        {state === "sent" ? (
          <div className="flex flex-col gap-4" role="status" data-testid="public-form-sent">
            <h2 className="text-h6-semibold text-primary">{t("public_intake_form.sent_title")}</h2>
            <p className="text-body-sm-regular whitespace-pre-line text-secondary">{message}</p>
            <button type="button" className="self-start text-body-sm-medium text-accent-primary" onClick={load}>
              {t("public_intake_form.send_another")}
            </button>
          </div>
        ) : (
          <form
            className="relative flex flex-col gap-4"
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            {form.fields.map((field) => {
              const id = `field-${field.id}`;
              const error = errors[field.id];
              const helpId = field.help_text ? `${id}-help` : undefined;
              const errorId = error ? `${id}-error` : undefined;
              const describedBy = [helpId, errorId].filter(Boolean).join(" ") || undefined;
              const common = {
                id,
                name: field.id,
                required: field.required,
                "aria-invalid": error ? true : undefined,
                "aria-describedby": describedBy,
                disabled: state === "sending",
              };
              const label = (
                <span className="text-body-sm-medium text-primary">
                  {field.label}
                  {field.required && (
                    <span className="text-danger-primary" aria-hidden="true">
                      {" "}
                      *
                    </span>
                  )}
                </span>
              );
              return (
                <div key={field.id} className="flex flex-col gap-1">
                  {field.type === "checkbox" ? (
                    <label htmlFor={id} className="flex items-center gap-2">
                      <input
                        {...common}
                        type="checkbox"
                        checked={values[field.id] === true}
                        onChange={(event) => setValues({ ...values, [field.id]: event.target.checked })}
                      />
                      {label}
                    </label>
                  ) : (
                    <label htmlFor={id} className="flex flex-col gap-1">
                      {label}
                      {field.type === "textarea" ? (
                        <textarea
                          {...common}
                          rows={6}
                          maxLength={10000}
                          className={inputClass}
                          placeholder={field.placeholder}
                          value={String(values[field.id] ?? "")}
                          onChange={(event) => setValues({ ...values, [field.id]: event.target.value })}
                        />
                      ) : field.type === "select" ? (
                        <select
                          {...common}
                          className={inputClass}
                          value={String(values[field.id] ?? "")}
                          onChange={(event) => setValues({ ...values, [field.id]: event.target.value })}
                        >
                          <option value="">{field.placeholder || "—"}</option>
                          {field.options.map((option) => (
                            <option key={option} value={option}>
                              {option}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <input
                          {...common}
                          type={field.type === "email" ? "email" : "text"}
                          autoComplete={field.type === "email" ? "email" : undefined}
                          maxLength={field.type === "email" ? 320 : 500}
                          className={inputClass}
                          placeholder={field.placeholder}
                          value={String(values[field.id] ?? "")}
                          onChange={(event) => setValues({ ...values, [field.id]: event.target.value })}
                        />
                      )}
                    </label>
                  )}
                  {field.help_text && (
                    <span id={helpId} className="text-body-xs-regular text-tertiary">
                      {field.help_text}
                    </span>
                  )}
                  {error && (
                    <span id={errorId} className="text-body-xs-regular text-danger-primary">
                      {error}
                    </span>
                  )}
                </div>
              );
            })}
            {/*
              The honeypot: off-screen, out of the tab order and the accessibility tree, and marked for password
              managers to leave alone, so only bots fill it in. A filled one gets a fake success.
            */}
            <div aria-hidden="true" className="absolute top-0 -left-[10000px] h-px w-px overflow-hidden">
              <label htmlFor="hp-field">{t("public_intake_form.honeypot_label")}</label>
              <input
                id="hp-field"
                name={form.honeypot}
                type="text"
                tabIndex={-1}
                autoComplete="off"
                data-1p-ignore="true"
                data-lpignore="true"
                data-bwignore="true"
                data-form-type="other"
                value={trap}
                onChange={(event) => setTrap(event.target.value)}
              />
            </div>
            {message && (
              <p role="alert" className="text-body-sm-regular text-danger-primary">
                {message}
              </p>
            )}
            <button
              type="submit"
              disabled={state === "sending"}
              className="self-start rounded-md bg-accent-primary px-4 py-2 text-body-sm-medium text-on-color disabled:opacity-60"
            >
              {state === "sending" ? t("public_intake_form.sending") : t("public_intake_form.send")}
            </button>
          </form>
        )}
      </div>
    </main>
  );
}

export default PublicIntakeFormPage;
