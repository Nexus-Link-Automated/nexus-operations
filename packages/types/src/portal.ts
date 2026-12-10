/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

/**
 * The customer portal (`plane.portal` in the API): a customer's contacts sign in with an emailed link and follow
 * their customer's requests. Staff types first (settings, contacts, "Reply to customer"), then what the portal itself
 * reads.
 */

/** A workspace's portal. Admins change it; members read it. */
export type TPortalSettings = {
  enabled: boolean;
  display_name: string;
  /** An https image URL, or "". */
  logo_url: string;
  /** The project where contacts' new requests become work items (its intake, when it has one). */
  intake_project_id: string | null;
  /** The portal's address, or null when Plane has no web address configured. */
  portal_url: string | null;
  /** Whether the instance can send email (sign-in links need it). */
  email_configured: boolean;
};

export type TPortalSettingsPayload = Partial<
  Pick<TPortalSettings, "enabled" | "display_name" | "logo_url" | "intake_project_id">
>;

export type TPortalContact = {
  id: string;
  customer_id: string;
  email: string;
  name: string;
  is_active: boolean;
  last_login_at: string | null;
  invited_at: string | null;
  created_at: string;
};

export type TPortalContactPayload = {
  email?: string;
  name?: string;
  is_active?: boolean;
  /** On create: email a sign-in link at once. */
  invite?: boolean;
};

/** One customer's portal switch and contacts. */
export type TCustomerPortal = {
  customer_id: string;
  enabled: boolean;
  workspace_enabled: boolean;
  portal_url: string | null;
  contacts: TPortalContact[];
};

export type TPortalCommentSource = "portal" | "staff";

/** A work item comment its customer's contacts can read in the portal. */
export type TWorkItemPortalComment = {
  comment_id: string;
  customer_request_id: string;
  customer_request_name: string;
  source: TPortalCommentSource;
  /** The contact who wrote it in the portal; "" for staff replies. */
  author_name: string;
};

/** The portal side of a work item: the requests a reply can go to, and which comments are shared. */
export type TWorkItemPortal = {
  can_reply: boolean;
  requests: { id: string; name: string; customer_id: string; customer_name: string }[];
  comments: TWorkItemPortalComment[];
};

export type TPortalErrorCode =
  | "CONTACT_EXISTS"
  | "INVALID_EMAIL"
  | "PORTAL_DISABLED"
  | "CUSTOMER_DISABLED"
  | "CONTACT_INACTIVE"
  | "EMAIL_NOT_CONFIGURED"
  | "INVITE_TOO_SOON"
  | "INVITE_LIMIT"
  | "NO_BASE_URL"
  | "INVALID_LOGO_URL"
  | "PROJECT_NOT_FOUND"
  | "REQUEST_NOT_FOUND"
  | "ALREADY_SHARED"
  | "BOT_COMMENT"
  | "FORBIDDEN"
  | "INVALID_LINK"
  | "NO_WORK_ITEM"
  | "UPLOAD_UNAVAILABLE"
  | "FILE_UNAVAILABLE"
  | "TITLE_REQUIRED"
  | "TITLE_TOO_LONG"
  | "INVALID_DESCRIPTION"
  | "BODY_REQUIRED"
  | "BODY_TOO_LONG";

// ----------------------------------------------------------------------------------- what the portal reads

/** What a contact is told about a request's progress; never a state name. */
export type TPortalStatus = "received" | "in_progress" | "done" | "closed";

export type TPortalBranding = { name: string; logo_url: string | null };

export type TPortalMe = {
  contact: { name: string; email: string };
  customer: { name: string };
  portal: TPortalBranding;
  /** Sent back in X-Portal-CSRF on every write. */
  csrf_token: string;
  session_expires_at: string;
};

export type TPortalRequest = {
  id: string;
  title: string;
  status: TPortalStatus;
  created_at: string;
  updated_at: string;
};

export type TPortalRequestDetail = TPortalRequest & {
  /** Reduced to basic formatting by the API. */
  description_html: string;
  /** False until the team has a work item for the request. */
  can_comment: boolean;
};

export type TPortalRequestPage = { results: TPortalRequest[]; total: number; next_offset: number | null };

export type TPortalComment = {
  id: string;
  /** Reduced to basic formatting by the API. */
  body_html: string;
  from_customer: boolean;
  author_name: string;
  mine: boolean;
  created_at: string;
};

export type TPortalAttachment = {
  id: string;
  name: string;
  type: string;
  size: number;
  author_name: string;
  mine: boolean;
  created_at: string;
};

/** A presigned upload: POST `fields` plus the file (last) as multipart form data to `url`. */
export type TPortalUploadData = { url: string; fields: Record<string, string> };
