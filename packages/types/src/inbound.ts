/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

/** Email (IMAP or an inbound webhook) and public web forms into a project's Intake (`plane.inbound` in the API). */

export type TInboundChannelKind = "imap" | "webhook" | "form";
export type TInboundChannelStatus = "ok" | "error" | "new";
export type TImapSecurity = "ssl" | "starttls";
export type TWebhookFormat = "generic" | "postmark" | "mailgun";
export type TFormFieldType = "text" | "textarea" | "email" | "select" | "checkbox";

/** One field of a web form. `maps_to`: title, description, email, `property:<id>`, or "" (listed in the description). */
export type TFormField = {
  id: string;
  label: string;
  type: TFormFieldType;
  required: boolean;
  options: string[];
  placeholder: string;
  help_text: string;
  maps_to: string;
};

/** A channel as the API returns it. Secrets are never returned: only whether one is set. */
export type TInboundChannel = {
  id: string;
  workspace_id: string;
  project_id: string;
  kind: TInboundChannelKind;
  name: string;
  is_enabled: boolean;
  ai_triage: boolean;
  auto_apply_suggestions: boolean;
  match_customers: boolean;
  status: TInboundChannelStatus;
  last_error: string;
  last_error_at: string | null;
  last_success_at: string | null;
  consecutive_failures: number;
  created_at: string;
  updated_at: string;
  /** Whether the instance has an AI provider; suggestions are made only then. */
  ai_available?: boolean;
  // imap
  imap_host?: string;
  imap_port?: number;
  imap_security?: TImapSecurity;
  imap_username?: string;
  has_password?: boolean;
  imap_folder?: string;
  imap_processed_folder?: string;
  poll_interval_seconds?: number;
  next_poll_at?: string | null;
  max_messages_per_poll?: number;
  max_message_bytes?: number;
  sender_hourly_limit?: number;
  // webhook
  webhook_format?: TWebhookFormat;
  has_token?: boolean;
  has_signing_key?: boolean;
  webhook_path?: string;
  // form
  form_anchor?: string | null;
  form_path?: string | null;
  form_title?: string;
  form_description?: string;
  form_fields?: TFormField[];
  form_success_message?: string;
  form_min_fill_seconds?: number;
  form_hourly_limit_per_ip?: number;
};

/** A webhook channel just created, or its token just rotated: the token is in this answer only. */
export type TInboundChannelWithToken = TInboundChannel & { token?: string };

/** What a create or update sends. Secrets (`imap_password`, `mailgun_signing_key`) are write-only. */
export type TInboundChannelInput = Partial<
  Omit<
    TInboundChannel,
    | "id"
    | "workspace_id"
    | "project_id"
    | "status"
    | "last_error"
    | "last_error_at"
    | "last_success_at"
    | "consecutive_failures"
    | "created_at"
    | "updated_at"
    | "ai_available"
    | "has_password"
    | "has_token"
    | "has_signing_key"
    | "webhook_path"
    | "form_anchor"
    | "form_path"
    | "next_poll_at"
  >
> & { imap_password?: string; mailgun_signing_key?: string };

export type TInboundMessageResult =
  | "created"
  | "commented"
  | "auto_reply"
  | "rate_limited"
  | "too_large"
  | "no_sender"
  | "failed";

export type TInboundMessage = {
  id: string;
  channel_id: string | null;
  source: "email" | "form";
  message_id: string;
  sender_email: string;
  sender_name: string;
  subject: string;
  result: TInboundMessageResult;
  detail: string;
  attempts: number;
  issue_id: string | null;
  comment_id: string | null;
  customer_id: string | null;
  customer_request_id: string | null;
  customer_match: "" | "email" | "domain" | "ambiguous" | "none";
  created_at: string;
};

export type TInboundMessagePage = { results: TInboundMessage[]; next_before: string | null };

export type TIntakeSuggestionKind = "label" | "priority" | "duplicate";
export type TIntakeSuggestionStatus = "open" | "applied" | "dismissed";

export type TIntakeSuggestion = {
  id: string;
  issue_id: string;
  kind: TIntakeSuggestionKind;
  label: { id: string; name: string; color: string } | null;
  priority: "urgent" | "high" | "medium" | "low" | "none" | null;
  duplicate_of: { id: string; name: string; sequence_id: number; project_identifier: string } | null;
  reason: string;
  status: TIntakeSuggestionStatus;
  auto_applied: boolean;
  decided_by: string | null;
  decided_at: string | null;
  created_at: string;
};

export type TIntakeSuggestions = { ai_available: boolean; results: TIntakeSuggestion[] };

/** A public web form as its page sees it: nothing about the project or workspace. */
export type TPublicForm = {
  title: string;
  description: string;
  success_message: string;
  fields: Omit<TFormField, "maps_to">[];
  /** The name of the hidden field people never fill in. */
  honeypot: string;
  /** Signed load time: a submission must come a few seconds later. */
  token: string;
};

export type TPublicFormSubmission = {
  token: string;
  values: Record<string, string | boolean>;
  [honeypot: string]: unknown;
};
