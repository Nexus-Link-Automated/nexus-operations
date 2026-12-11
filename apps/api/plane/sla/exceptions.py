# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Errors the SLA views raise; each becomes `{"error": ..., "code": ..., "errors": ...}` with its status."""

from rest_framework import status


class SLAError(Exception):
    http_status = status.HTTP_400_BAD_REQUEST
    code = None

    def __init__(self, message: str, *, code: str | None = None, errors: dict | None = None):
        super().__init__(message)
        self.message = message
        if code:
            self.code = code
        self.errors = errors

    def body(self) -> dict:
        body = {"error": self.message}
        if self.code:
            body["code"] = self.code
        if self.errors:
            body["errors"] = self.errors
        return body


class Invalid(SLAError):
    code = "INVALID_SLA_POLICY"


class Forbidden(SLAError):
    http_status = status.HTTP_403_FORBIDDEN


class NotFound(SLAError):
    http_status = status.HTTP_404_NOT_FOUND
