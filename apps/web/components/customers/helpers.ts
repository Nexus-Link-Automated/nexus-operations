/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { EUserPermissions } from "@plane/constants";
import { CustomerServiceError } from "@plane/services";
import type { TCustomerErrorCode, TCustomerProperty, TCustomerPropertyValues } from "@plane/types";
import { CUSTOMER_CONTRACT_STATUSES, CUSTOMER_STAGES } from "@plane/types";
import { renderFormattedDate } from "@plane/utils";
// hooks
import { useUserPermissions } from "@/hooks/store/user";

type TTranslate = (key: string, params?: Record<string, unknown>) => string;

export type TCustomerAccess = {
  /** The workspace role is known. Until then nothing is gated open or closed. */
  isLoaded: boolean;
  /** A workspace member or admin: reads and changes customers, requests and links. Guests get 403 from the API. */
  canUse: boolean;
  /** A workspace admin: adds, changes and removes customer properties. */
  canManageProperties: boolean;
};

/** What the customer endpoints allow this user, decided by the workspace role as the API decides it. */
export const useCustomerAccess = (workspaceSlug: string | undefined): TCustomerAccess => {
  const { getWorkspaceRoleByWorkspaceSlug } = useUserPermissions();
  const role = Number((workspaceSlug && getWorkspaceRoleByWorkspaceSlug(workspaceSlug)) ?? 0);
  return {
    isLoaded: role > 0,
    canUse: role >= EUserPermissions.MEMBER,
    canManageProperties: role >= EUserPermissions.ADMIN,
  };
};

/** The refusal codes with their own text in the `customers.errors` strings. */
const KNOWN_ERROR_CODES = new Set<string>([
  "CUSTOMER_NAME_EXISTS",
  "PROPERTY_NAME_EXISTS",
  "PROJECT_FORBIDDEN",
  "PROJECT_NOT_FOUND",
  "LINK_NOT_FOUND",
] satisfies TCustomerErrorCode[]);

/** The API's refusal in words: a known code's own text, then the API's message, then a generic one. */
export const customerErrorMessage = (t: TTranslate, error: unknown): string => {
  if (error instanceof CustomerServiceError) {
    if (error.code && KNOWN_ERROR_CODES.has(error.code)) return t(`customers.errors.${error.code}`);
    if (error.status === 403) return t("customers.errors.forbidden");
    if (error.message && error.status !== 0 && error.status < 500) return error.message;
  }
  return t("customers.errors.generic");
};

/** The label of a stage or contract status, or the stored text when it is not one of Plane's. */
export const stageLabel = (t: TTranslate, stage: string | null | undefined) =>
  stage ? ((CUSTOMER_STAGES as readonly string[]).includes(stage) ? t(`customers.stage.${stage}`) : stage) : "";

export const contractStatusLabel = (t: TTranslate, status: string | null | undefined) =>
  status
    ? (CUSTOMER_CONTRACT_STATUSES as readonly string[]).includes(status)
      ? t(`customers.contract_status.${status}`)
      : status
    : "";

// ---------------------------------------------------------------- descriptions

const escapeHtml = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Plain text from the form as the HTML the API stores: one paragraph per line. */
export const textToHtml = (text: string) => {
  const lines = text.trim().split(/\r?\n/);
  if (!text.trim()) return "<p></p>";
  return lines.map((line) => `<p>${escapeHtml(line)}</p>`).join("");
};

// ---------------------------------------------------------------- property values

/** The types the form edits. RELATION to work items and FILE are shown, but set through the API. */
export const isEditableProperty = (property: TCustomerProperty) =>
  property.property_type !== "FILE" && !(property.property_type === "RELATION" && property.relation_type !== "USER");

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const isValidEmail = (value: string) => EMAIL.test(value.trim());

/** As the API accepts a URL: with a scheme, or a bare host it reads as https. */
export const isValidUrl = (value: string) => {
  const trimmed = value.trim();
  if (!trimmed || /\s/.test(trimmed)) return false;
  try {
    const url = new URL(trimmed.includes("://") ? trimmed : `https://${trimmed}`);
    return ["http:", "https:"].includes(url.protocol) && url.hostname.includes(".");
  } catch {
    return false;
  }
};

/**
 * The first problem with a property's values, as an i18n key and its params, or null. The API checks again; this only
 * saves a round trip for what the form can see.
 */
export const propertyValueError = (
  property: TCustomerProperty,
  values: string[]
): { key: string; params?: Record<string, unknown> } | null => {
  const filled = values.map((value) => value.trim()).filter(Boolean);
  if (property.is_required && filled.length === 0) {
    return { key: "customers.form.validation.required", params: { name: property.display_name } };
  }
  for (const value of filled) {
    if (property.property_type === "DECIMAL" && !Number.isFinite(Number(value))) {
      return { key: "customers.form.validation.number_invalid", params: { name: property.display_name } };
    }
    if (property.property_type === "EMAIL" && !isValidEmail(value)) {
      return { key: "customers.form.validation.email_invalid" };
    }
    if (property.property_type === "URL" && !isValidUrl(value)) {
      return { key: "customers.form.validation.url_invalid" };
    }
  }
  return null;
};

/** The values that changed, per property, ready for `setValues` (blank entries dropped). */
export const changedValues = (
  properties: TCustomerProperty[],
  before: TCustomerPropertyValues,
  after: TCustomerPropertyValues
): TCustomerPropertyValues => {
  const changes: TCustomerPropertyValues = {};
  for (const property of properties) {
    if (!isEditableProperty(property)) continue;
    const next = (after[property.id] ?? []).map((value) => value.trim()).filter(Boolean);
    const previous = before[property.id] ?? [];
    if (next.length !== previous.length || next.some((value, index) => value !== previous[index])) {
      changes[property.id] = next;
    }
  }
  return changes;
};

/** A property's values as text for reading. */
export const formatPropertyValues = (
  t: TTranslate,
  property: TCustomerProperty,
  values: string[] | undefined,
  memberName: (id: string) => string | undefined
): string => {
  if (!values || values.length === 0) return "";
  return values
    .map((value) => {
      switch (property.property_type) {
        case "OPTION":
          return property.options.find((option) => option.id === value)?.name ?? "";
        case "BOOLEAN":
          return t(value === "True" ? "customers.value.yes" : "customers.value.no");
        case "DATETIME":
          return renderFormattedDate(value) ?? value;
        case "RELATION":
          return property.relation_type === "USER" ? (memberName(value) ?? value) : value;
        default:
          return value;
      }
    })
    .filter(Boolean)
    .join(", ");
};
