/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { API_BASE_URL, SPACE_BASE_PATH, SPACE_BASE_URL } from "@plane/constants";
import { InboundServiceError } from "@plane/services";
import type {
  TFormField,
  TFormFieldType,
  TInboundChannel,
  TInboundChannelInput,
  TInboundChannelKind,
} from "@plane/types";

export const CHANNEL_KINDS: TInboundChannelKind[] = ["imap", "webhook", "form"];
export const FIELD_TYPES: TFormFieldType[] = ["text", "textarea", "email", "select", "checkbox"];

const origin = () => (typeof window === "undefined" ? "" : window.location.origin);

/** The webhook address to give the email provider; the token goes in the last segment (it is never stored). */
export function webhookUrl(channel: Pick<TInboundChannel, "id">, token?: string): string {
  const base = (API_BASE_URL.replace(/\/+$/, "") || origin()) + `/api/v1/inbound/email/${channel.id}/`;
  return token ? `${base}${token}/` : base;
}

/**
 * The recommended webhook address: the token as the HTTP basic-auth password (`https://inbound:<token>@host/...`).
 * Postmark, Mailgun and most providers take it, and unlike a path segment it stays out of server access logs.
 */
export function webhookBasicAuthUrl(channel: Pick<TInboundChannel, "id">, token: string): string {
  const plain = webhookUrl(channel);
  try {
    const url = new URL(plain);
    url.username = "inbound";
    url.password = token;
    return url.toString();
  } catch {
    // No absolute base to build on (should not happen in a browser): the path form still works.
    return webhookUrl(channel, token);
  }
}

/** The public form's address in the space app. */
export function formUrl(anchor: string | null | undefined): string {
  if (!anchor) return "";
  const base = (SPACE_BASE_URL.trim() || origin()) + SPACE_BASE_PATH.replace(/\/+$/, "");
  return `${base}/forms/${anchor}`;
}

/** The editable state of the channel dialog: every input as text, booleans as booleans. */
export type TChannelDraft = {
  kind: TInboundChannelKind;
  name: string;
  is_enabled: boolean;
  ai_triage: boolean;
  auto_apply_suggestions: boolean;
  match_customers: boolean;
  imap_host: string;
  imap_port: string;
  imap_security: "ssl" | "starttls";
  imap_username: string;
  imap_password: string;
  imap_folder: string;
  imap_processed_folder: string;
  poll_interval_seconds: string;
  webhook_format: "generic" | "postmark" | "mailgun";
  mailgun_signing_key: string;
  form_title: string;
  form_description: string;
  form_success_message: string;
  form_fields: TFormField[];
};

export function newField(index: number, type: TFormFieldType = "text"): TFormField {
  return {
    id: `field_${index + 1}`,
    label: "",
    type,
    required: false,
    options: [],
    placeholder: "",
    help_text: "",
    maps_to: "",
  };
}

const DEFAULT_FORM_FIELDS: TFormField[] = [
  { ...newField(0), id: "subject", label: "Subject", required: true, maps_to: "title" },
  { ...newField(1, "email"), id: "email", label: "Your email", required: true, maps_to: "email" },
  { ...newField(2, "textarea"), id: "details", label: "Details", maps_to: "description" },
];

export function draftFor(kind: TInboundChannelKind, channel?: TInboundChannel): TChannelDraft {
  return {
    kind: channel?.kind ?? kind,
    name: channel?.name ?? "",
    is_enabled: channel?.is_enabled ?? true,
    ai_triage: channel?.ai_triage ?? true,
    auto_apply_suggestions: channel?.auto_apply_suggestions ?? false,
    match_customers: channel?.match_customers ?? true,
    imap_host: channel?.imap_host ?? "",
    imap_port: String(channel?.imap_port ?? 993),
    imap_security: channel?.imap_security ?? "ssl",
    imap_username: channel?.imap_username ?? "",
    imap_password: "",
    imap_folder: channel?.imap_folder ?? "INBOX",
    imap_processed_folder: channel?.imap_processed_folder ?? "",
    poll_interval_seconds: String(channel?.poll_interval_seconds ?? 300),
    webhook_format: channel?.webhook_format ?? "generic",
    mailgun_signing_key: "",
    form_title: channel?.form_title ?? "",
    form_description: channel?.form_description ?? "",
    form_success_message: channel?.form_success_message ?? "",
    form_fields: channel?.form_fields ?? DEFAULT_FORM_FIELDS.map((field) => ({ ...field })),
  };
}

const KIND_KEYS: Record<TInboundChannelKind, (keyof TChannelDraft)[]> = {
  imap: [
    "imap_host",
    "imap_port",
    "imap_security",
    "imap_username",
    "imap_password",
    "imap_folder",
    "imap_processed_folder",
    "poll_interval_seconds",
  ],
  webhook: ["webhook_format", "mailgun_signing_key"],
  form: ["form_title", "form_description", "form_success_message", "form_fields"],
};
const COMMON_KEYS: (keyof TChannelDraft)[] = [
  "name",
  "is_enabled",
  "ai_triage",
  "auto_apply_suggestions",
  "match_customers",
];
const NUMBER_KEYS = new Set<keyof TChannelDraft>(["imap_port", "poll_interval_seconds"]);
/** Write-only: sent only when typed, so leaving one empty keeps the stored secret. */
const SECRET_KEYS = new Set<keyof TChannelDraft>(["imap_password", "mailgun_signing_key"]);

/**
 * What to send: on create everything that applies to the kind; on edit only what changed. A secret is sent only
 * when one was typed, so an edit never clears it by accident.
 */
export function toInput(draft: TChannelDraft, original?: TInboundChannel): TInboundChannelInput {
  const before = original ? draftFor(original.kind, original) : undefined;
  const input: Record<string, unknown> = original ? {} : { kind: draft.kind };
  for (const key of [...COMMON_KEYS, ...KIND_KEYS[draft.kind]]) {
    const value = draft[key];
    if (SECRET_KEYS.has(key)) {
      if (typeof value === "string" && value !== "") input[key] = value;
      continue;
    }
    if (before && JSON.stringify(before[key]) === JSON.stringify(value)) continue;
    input[key] = NUMBER_KEYS.has(key) ? Number(value) : typeof value === "string" ? value.trim() : value;
  }
  return input as TInboundChannelInput;
}

/** The API's message for a refusal, or a generic one. */
export function inboundErrorMessage(t: (key: string) => string, error: unknown): string {
  // Only the API's own words: not the client's "request failed (500)" stand-in for a crash or a network error.
  if (error instanceof InboundServiceError && error.reason) return error.reason;
  return t("intake_channels.errors.generic");
}

/** The API's limits on a form (`plane.inbound.forms`). */
export const MAX_FORM_FIELDS = 20;
const MAX_FORM_OPTIONS = 50;
const SINGLE_MAPPINGS = new Set(["title", "description", "email"]);

/**
 * What the form builder can check before saving, per field index, as i18n keys under `intake_channels.form.errors`.
 * The API checks the same and more (property mappings); its answers are shown per field by `formFieldRowErrors`.
 */
export function validateFormFields(fields: TFormField[]): { form?: string; rows: Record<number, string[]> } {
  const rows: Record<number, string[]> = {};
  const add = (index: number, key: string) => (rows[index] ??= []).push(key);
  const seen = new Map<string, number>();
  fields.forEach((field, index) => {
    if (!field.label.trim()) add(index, "label_required");
    if (field.type === "select") {
      const options = field.options.map((option) => option.trim()).filter(Boolean);
      if (options.length === 0) add(index, "options_required");
      else if (options.length > MAX_FORM_OPTIONS) add(index, "too_many_options");
      else if (new Set(options).size !== options.length) add(index, "options_unique");
    }
    if (field.maps_to && (SINGLE_MAPPINGS.has(field.maps_to) || field.maps_to.startsWith("property:"))) {
      if (seen.has(field.maps_to)) add(index, "mapping_taken");
      else seen.set(field.maps_to, index);
    }
  });
  const form = fields.length === 0 ? "no_fields" : fields.length > MAX_FORM_FIELDS ? "too_many_fields" : undefined;
  return { form, rows };
}

/** The API's per-field form errors (`{"form_fields[2]": {"label": "Required."}}`) as one line per field index. */
export function formFieldRowErrors(error: unknown): Record<number, string> {
  if (!(error instanceof InboundServiceError)) return {};
  const rows: Record<number, string> = {};
  for (const [key, value] of Object.entries(error.fieldErrors)) {
    const match = /^form_fields\[(\d+)\]$/.exec(key);
    if (!match) continue;
    rows[Number(match[1])] =
      value && typeof value === "object" && !Array.isArray(value)
        ? Object.entries(value as Record<string, unknown>)
            .map(([name, text]) => `${name}: ${Array.isArray(text) ? text.join(" ") : String(text)}`)
            .join(" ")
        : Array.isArray(value)
          ? value.join(" ")
          : String(value);
  }
  return rows;
}

/** Field errors as text per field (nested form-field errors are flattened to one line). */
export function inboundFieldErrors(error: unknown): Record<string, string> {
  if (!(error instanceof InboundServiceError)) return {};
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(error.fieldErrors)) {
    out[key] = Array.isArray(value) ? value.join(" ") : typeof value === "string" ? value : JSON.stringify(value);
  }
  return out;
}
