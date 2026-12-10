/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { API_BASE_URL } from "@plane/constants";
import type { TPublicForm, TPublicFormSubmission } from "@plane/types";
import { APIService } from "../api.service";
import { InboundServiceError, toInboundError } from "./inbound-channel.service";

/**
 * Why a public form could not be loaded or sent, for the page to explain in the visitor's language:
 * - `closed`: no such form, or it was turned off or moved to a new address (404);
 * - `too_fast`: sent sooner than the form's minimum fill time;
 * - `expired`: the load-time token is too old or not valid; the page fetches a new one and keeps the answers;
 * - `rate_limited`: too many submissions from this network or to this form (429);
 * - `invalid`: some answers were refused (the field errors say which);
 * - `failed`: anything else (network, server error), worth trying again.
 */
export type TPublicFormProblem = "closed" | "too_fast" | "expired" | "rate_limited" | "invalid" | "failed";

export function publicFormProblem(error: unknown): TPublicFormProblem {
  if (!(error instanceof InboundServiceError)) return "failed";
  if (error.status === 404) return "closed";
  if (error.status === 429) return "rate_limited";
  if (error.code === "TOO_FAST") return "too_fast";
  if (error.code === "FORM_EXPIRED" || error.code === "FORM_TOKEN_INVALID") return "expired";
  if (error.status === 400 && Object.keys(error.fieldErrors).length > 0) return "invalid";
  return "failed";
}

/** What the page can check before sending: required answers and the shape of an email address. */
export type TPublicFormAnswerProblem = "required" | "email";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function publicFormAnswerProblems(
  fields: TPublicForm["fields"],
  values: Record<string, string | boolean>
): Record<string, TPublicFormAnswerProblem> {
  const problems: Record<string, TPublicFormAnswerProblem> = {};
  for (const field of fields) {
    const value = values[field.id];
    if (field.type === "checkbox") {
      if (field.required && value !== true) problems[field.id] = "required";
      continue;
    }
    const text = typeof value === "string" ? value.trim() : "";
    if (field.required && !text) problems[field.id] = "required";
    else if (text && field.type === "email" && !EMAIL.test(text)) problems[field.id] = "email";
  }
  return problems;
}

/** A project's public web form, for the space app: no sign-in. Failures are thrown as `InboundServiceError`. */
export class PublicFormService extends APIService {
  constructor(BASE_URL?: string) {
    super(BASE_URL || API_BASE_URL);
  }

  async retrieve(anchor: string): Promise<TPublicForm> {
    return this.get(`/api/public/inbound-forms/${encodeURIComponent(anchor)}/`)
      .then((response) => response?.data as TPublicForm)
      .catch((error) => {
        throw toInboundError(error);
      });
  }

  /** What the page shows afterwards. A submission the server took for spam gets the same answer. */
  async submit(anchor: string, data: TPublicFormSubmission): Promise<{ message: string }> {
    return this.post(`/api/public/inbound-forms/${encodeURIComponent(anchor)}/submit/`, data)
      .then((response) => response?.data as { message: string })
      .catch((error) => {
        throw toInboundError(error);
      });
  }
}
