/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { API_BASE_URL } from "@plane/constants";
import type {
  TCustomerPortal,
  TPortalContact,
  TPortalContactPayload,
  TPortalSettings,
  TPortalSettingsPayload,
  TWorkItemPortal,
  TWorkItemPortalComment,
} from "@plane/types";
import { APIService } from "../api.service";
import { toPortalError } from "./helpers";

/**
 * The staff side of the customer portal, on the web app's session routes: workspace portal settings (admins change
 * them), a customer's portal and contacts (admins and members), and "Reply to customer" on work item comments. Every
 * failure is thrown as a `PortalServiceError`.
 */
export class PortalAdminService extends APIService {
  constructor(BASE_URL?: string) {
    super(BASE_URL || API_BASE_URL);
  }

  private ws(workspaceSlug: string) {
    return `/api/workspaces/${workspaceSlug}`;
  }

  private customer(workspaceSlug: string, customerId: string) {
    return `${this.ws(workspaceSlug)}/customers/${customerId}/portal/`;
  }

  private workItem(workspaceSlug: string, projectId: string, workItemId: string) {
    return `${this.ws(workspaceSlug)}/projects/${projectId}/work-items/${workItemId}/portal/`;
  }

  async settings(workspaceSlug: string): Promise<TPortalSettings> {
    return this.get(`${this.ws(workspaceSlug)}/portal-settings/`)
      .then((res) => res?.data)
      .catch((error) => {
        throw toPortalError(error);
      });
  }

  async updateSettings(workspaceSlug: string, data: TPortalSettingsPayload): Promise<TPortalSettings> {
    return this.patch(`${this.ws(workspaceSlug)}/portal-settings/`, data)
      .then((res) => res?.data)
      .catch((error) => {
        throw toPortalError(error);
      });
  }

  async customerPortal(workspaceSlug: string, customerId: string): Promise<TCustomerPortal> {
    return this.get(this.customer(workspaceSlug, customerId))
      .then((res) => res?.data)
      .catch((error) => {
        throw toPortalError(error);
      });
  }

  async setCustomerPortal(workspaceSlug: string, customerId: string, enabled: boolean): Promise<TCustomerPortal> {
    return this.patch(this.customer(workspaceSlug, customerId), { enabled })
      .then((res) => res?.data)
      .catch((error) => {
        throw toPortalError(error);
      });
  }

  async addContact(workspaceSlug: string, customerId: string, data: TPortalContactPayload): Promise<TPortalContact> {
    return this.post(`${this.customer(workspaceSlug, customerId)}contacts/`, data)
      .then((res) => res?.data)
      .catch((error) => {
        throw toPortalError(error);
      });
  }

  async updateContact(
    workspaceSlug: string,
    customerId: string,
    contactId: string,
    data: Pick<TPortalContactPayload, "name" | "is_active">
  ): Promise<TPortalContact> {
    return this.patch(`${this.customer(workspaceSlug, customerId)}contacts/${contactId}/`, data)
      .then((res) => res?.data)
      .catch((error) => {
        throw toPortalError(error);
      });
  }

  async removeContact(workspaceSlug: string, customerId: string, contactId: string): Promise<void> {
    await this.delete(`${this.customer(workspaceSlug, customerId)}contacts/${contactId}/`).catch((error) => {
      throw toPortalError(error);
    });
  }

  async inviteContact(workspaceSlug: string, customerId: string, contactId: string): Promise<TPortalContact> {
    return this.post(`${this.customer(workspaceSlug, customerId)}contacts/${contactId}/invite/`, {})
      .then((res) => res?.data)
      .catch((error) => {
        throw toPortalError(error);
      });
  }

  async workItemPortal(workspaceSlug: string, projectId: string, workItemId: string): Promise<TWorkItemPortal> {
    return this.get(this.workItem(workspaceSlug, projectId, workItemId))
      .then((res) => res?.data)
      .catch((error) => {
        throw toPortalError(error);
      });
  }

  async shareComment(
    workspaceSlug: string,
    projectId: string,
    workItemId: string,
    commentId: string,
    customerRequestId: string
  ): Promise<TWorkItemPortalComment> {
    return this.post(`${this.workItem(workspaceSlug, projectId, workItemId)}comments/${commentId}/`, {
      customer_request_id: customerRequestId,
    })
      .then((res) => res?.data)
      .catch((error) => {
        throw toPortalError(error);
      });
  }

  async unshareComment(workspaceSlug: string, projectId: string, workItemId: string, commentId: string) {
    await this.delete(`${this.workItem(workspaceSlug, projectId, workItemId)}comments/${commentId}/`).catch((error) => {
      throw toPortalError(error);
    });
  }
}
