/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useState } from "react";
import { useParams } from "react-router";
// plane imports
import { useTranslation } from "@plane/i18n";
import { InboundServiceError, PublicFormService } from "@plane/services";
import type { TPublicForm } from "@plane/types";
// components
import { LogoSpinner } from "@/components/common/logo-spinner";

const formService = new PublicFormService();

const inputClass =
  "w-full rounded-md border border-subtle bg-surface-1 px-3 py-2 text-body-sm-regular text-primary outline-none focus:border-accent-strong";

/**
 * A project's public intake form. No sign-in; the page shows only the form's own title, description and fields.
 * The hidden field and the load-time token are the spam checks; the server decides.
 */
function PublicIntakeFormPage() {
  const { anchor = "" } = useParams();
  const { t } = useTranslation();
  const [form, setForm] = useState<TPublicForm | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "missing" | "sending" | "sent">("loading");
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
      .catch(() => setState("missing"));
  };

  useEffect(load, [anchor]);

  if (state === "loading") return <LogoSpinner />;
  if (state === "missing" || !form)
    return (
      <main className="flex min-h-screen items-center justify-center bg-surface-2 p-6">
        <p className="text-body-sm-regular text-secondary">{t("public_intake_form.not_found")}</p>
      </main>
    );

  const submit = async () => {
    setState("sending");
    setErrors({});
    setMessage("");
    try {
      const answer = await formService.submit(anchor, { token: form.token, values, [form.honeypot]: trap });
      setMessage(answer.message);
      setState("sent");
    } catch (error) {
      const refusal = error instanceof InboundServiceError ? error : null;
      const fieldErrors = refusal?.fieldErrors ?? {};
      setErrors(Object.fromEntries(Object.entries(fieldErrors).map(([key, value]) => [key, String(value)])));
      setMessage(refusal?.message || t("public_intake_form.failed"));
      setState("ready");
    }
  };

  return (
    <main className="flex min-h-screen justify-center bg-surface-2 px-4 py-10">
      <div className="shadow-sm flex w-full max-w-xl flex-col gap-6 rounded-xl border border-subtle bg-surface-1 p-6">
        <header className="flex flex-col gap-2">
          <h1 className="text-h4-semibold text-primary">{form.title}</h1>
          {form.description && (
            <p className="text-body-sm-regular whitespace-pre-line text-secondary">{form.description}</p>
          )}
        </header>
        {state === "sent" ? (
          <div className="flex flex-col gap-4" role="status">
            <h2 className="text-h6-semibold text-primary">{t("public_intake_form.sent_title")}</h2>
            <p className="text-body-sm-regular whitespace-pre-line text-secondary">{message}</p>
            <button type="button" className="self-start text-body-sm-medium text-accent-primary" onClick={load}>
              {t("public_intake_form.send_another")}
            </button>
          </div>
        ) : (
          <form
            className="flex flex-col gap-4"
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            {form.fields.map((field) => {
              const id = `field-${field.id}`;
              const error = errors[field.id];
              const label = (
                <span className="text-body-sm-medium text-primary">
                  {field.label}
                  {field.required && <span className="text-danger-primary"> *</span>}
                </span>
              );
              return (
                <div key={field.id} className="flex flex-col gap-1">
                  {field.type === "checkbox" ? (
                    <label htmlFor={id} className="flex items-center gap-2">
                      <input
                        id={id}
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
                          id={id}
                          rows={6}
                          maxLength={10000}
                          className={inputClass}
                          placeholder={field.placeholder}
                          required={field.required}
                          value={String(values[field.id] ?? "")}
                          onChange={(event) => setValues({ ...values, [field.id]: event.target.value })}
                        />
                      ) : field.type === "select" ? (
                        <select
                          id={id}
                          className={inputClass}
                          required={field.required}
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
                          id={id}
                          type={field.type === "email" ? "email" : "text"}
                          maxLength={field.type === "email" ? 320 : 500}
                          className={inputClass}
                          placeholder={field.placeholder}
                          required={field.required}
                          value={String(values[field.id] ?? "")}
                          onChange={(event) => setValues({ ...values, [field.id]: event.target.value })}
                        />
                      )}
                    </label>
                  )}
                  {field.help_text && <span className="text-body-xs-regular text-tertiary">{field.help_text}</span>}
                  {error && (
                    <span role="alert" className="text-body-xs-regular text-danger-primary">
                      {error}
                    </span>
                  )}
                </div>
              );
            })}
            {/* The honeypot: hidden from people and screen readers, filled in only by bots. */}
            <div aria-hidden="true" className="absolute -left-[10000px] h-px w-px overflow-hidden">
              <label htmlFor="hp-field">{t("public_intake_form.honeypot_label")}</label>
              <input
                id="hp-field"
                name={form.honeypot}
                type="text"
                tabIndex={-1}
                autoComplete="off"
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
