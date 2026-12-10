/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { API_BASE_URL } from "@plane/constants";
import type { TPublicForm, TPublicFormSubmission } from "@plane/types";
import { APIService } from "../api.service";
import { toInboundError } from "./inbound-channel.service";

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
