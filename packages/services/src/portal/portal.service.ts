/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { API_BASE_URL } from "@plane/constants";
import type {
  TPortalAttachment,
  TPortalBranding,
  TPortalComment,
  TPortalMe,
  TPortalRequestDetail,
  TPortalRequestPage,
  TPortalUploadData,
} from "@plane/types";
import { APIService } from "../api.service";
import { PortalServiceError, toPortalError } from "./helpers";

/**
 * The portal itself, for a contact (`/api/portal/<portal key>/`), used by the space app. The session is an HttpOnly
 * cookie scoped to that path; writes carry the session's CSRF token, which `me()` (and `verify()`) hand out and this
 * service keeps in memory only.
 */
export class PortalService extends APIService {
  private csrfToken: string | null = null;

  constructor(
    private readonly portalKey: string,
    BASE_URL?: string
  ) {
    super(BASE_URL || API_BASE_URL);
  }

  private path(suffix = "") {
    return `/api/portal/${encodeURIComponent(this.portalKey)}/${suffix}`;
  }

  private headers() {
    return this.csrfToken ? { headers: { "X-Portal-CSRF": this.csrfToken } } : {};
  }

  private remember(me: TPortalMe): TPortalMe {
    this.csrfToken = me.csrf_token;
    return me;
  }

  async branding(): Promise<TPortalBranding> {
    return this.get(this.path())
      .then((res) => res?.data)
      .catch((error) => {
        throw toPortalError(error);
      });
  }

  /** Always resolves the same way for a well-formed address: the API never says whether it is registered. */
  async requestLink(email: string): Promise<{ message: string }> {
    return this.post(this.path("auth/link/"), { email })
      .then((res) => res?.data)
      .catch((error) => {
        throw toPortalError(error);
      });
  }

  async verify(token: string): Promise<TPortalMe> {
    return this.post(this.path("auth/verify/"), { token })
      .then((res) => this.remember(res?.data))
      .catch((error) => {
        throw toPortalError(error);
      });
  }

  async me(): Promise<TPortalMe> {
    return this.get(this.path("me/"))
      .then((res) => this.remember(res?.data))
      .catch((error) => {
        throw toPortalError(error);
      });
  }

  /** End the session. The CSRF token is forgotten whatever the answer; a failure is still thrown, so the page can say
   * the sign-out didn't go through (the cookie may still be valid). */
  async logout(): Promise<void> {
    try {
      await this.post(this.path("auth/logout/"), {});
    } catch (error) {
      throw toPortalError(error);
    } finally {
      this.csrfToken = null;
    }
  }

  async requests(offset = 0): Promise<TPortalRequestPage> {
    return this.get(this.path("requests/"), offset ? { params: { offset } } : {})
      .then((res) => res?.data)
      .catch((error) => {
        throw toPortalError(error);
      });
  }

  async getRequest(requestId: string): Promise<TPortalRequestDetail> {
    return this.get(this.path(`requests/${requestId}/`))
      .then((res) => res?.data)
      .catch((error) => {
        throw toPortalError(error);
      });
  }

  async createRequest(title: string, description: string): Promise<TPortalRequestDetail> {
    return this.post(this.path("requests/"), { title, description }, this.headers())
      .then((res) => res?.data)
      .catch((error) => {
        throw toPortalError(error);
      });
  }

  async comments(requestId: string): Promise<TPortalComment[]> {
    return this.get(this.path(`requests/${requestId}/comments/`))
      .then((res) => res?.data)
      .catch((error) => {
        throw toPortalError(error);
      });
  }

  async addComment(requestId: string, body: string): Promise<TPortalComment> {
    return this.post(this.path(`requests/${requestId}/comments/`), { body }, this.headers())
      .then((res) => res?.data)
      .catch((error) => {
        throw toPortalError(error);
      });
  }

  async attachments(requestId: string): Promise<TPortalAttachment[]> {
    return this.get(this.path(`requests/${requestId}/attachments/`))
      .then((res) => res?.data)
      .catch((error) => {
        throw toPortalError(error);
      });
  }

  /** Where the browser downloads an attachment (the API redirects to a short-lived storage link). */
  attachmentUrl(requestId: string, attachmentId: string): string {
    return `${this.baseURL}${this.path(`requests/${requestId}/attachments/${attachmentId}/`)}`;
  }

  /**
   * Check an attachment can be downloaded before the browser leaves the page for it: the API answers with a redirect
   * to storage, or with a refusal (401 signed out, 404, 503 FILE_UNAVAILABLE when storage is down). The redirect is
   * not followed here (the browser then opens `attachmentUrl`, which hands out a fresh link). `fetcher` is injected in
   * tests.
   */
  async checkAttachment(
    requestId: string,
    attachmentId: string,
    fetcher: typeof fetch = (...args) => fetch(...args)
  ): Promise<void> {
    let response: Response;
    try {
      response = await fetcher(this.attachmentUrl(requestId, attachmentId), {
        credentials: "include",
        redirect: "manual",
      });
    } catch {
      throw new PortalServiceError(0, undefined);
    }
    if (response.type === "opaqueredirect" || (response.status >= 200 && response.status < 400)) return;
    const data = await response.json().catch(() => undefined);
    throw new PortalServiceError(response.status, data);
  }

  /**
   * Attach a file: the API checks its type and size and hands out a presigned upload, the browser sends the file
   * straight to storage, then the API is told the upload is done. `upload` is injected in tests.
   */
  async addAttachment(
    requestId: string,
    file: File,
    upload: (data: TPortalUploadData, file: File) => Promise<void> = uploadToStorage
  ): Promise<TPortalAttachment> {
    const started = await this.post(
      this.path(`requests/${requestId}/attachments/`),
      { name: file.name, type: file.type, size: file.size },
      this.headers()
    )
      .then((res) => res?.data as { attachment: TPortalAttachment; upload_data: TPortalUploadData })
      .catch((error) => {
        throw toPortalError(error);
      });
    await upload(started.upload_data, file);
    return this.patch(this.path(`requests/${requestId}/attachments/${started.attachment.id}/`), {}, this.headers())
      .then((res) => res?.data)
      .catch((error) => {
        throw toPortalError(error);
      });
  }
}

/** POST a file to a presigned storage upload, with no cookies. */
export async function uploadToStorage(data: TPortalUploadData, file: File): Promise<void> {
  const form = new FormData();
  Object.entries(data.fields).forEach(([key, value]) => form.append(key, value));
  form.append("file", file);
  const response = await fetch(data.url, { method: "POST", body: form, credentials: "omit" });
  if (!response.ok) throw new PortalServiceError(response.status, { error: "The upload failed." });
}
