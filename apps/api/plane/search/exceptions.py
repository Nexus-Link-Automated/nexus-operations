# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Errors the search endpoints answer with: `{"error": ..., "code": ...}` and the status."""

from rest_framework import status


class SearchError(Exception):
    http_status = status.HTTP_400_BAD_REQUEST
    code = None

    def __init__(self, message: str, *, code: str | None = None, extra: dict | None = None):
        super().__init__(message)
        self.message = message
        if code:
            self.code = code
        self.extra = extra or {}

    def body(self) -> dict:
        body = {"error": self.message}
        if self.code:
            body["code"] = self.code
        body.update(self.extra)
        return body


class Invalid(SearchError):
    code = "INVALID_REQUEST"

    def __init__(self, errors):
        super().__init__("The request is not valid.", extra={"errors": errors})


class AskNotConfigured(SearchError):
    http_status = status.HTTP_409_CONFLICT
    code = "ASK_NOT_CONFIGURED"


class ProviderFailed(SearchError):
    http_status = status.HTTP_502_BAD_GATEWAY
    code = "ASK_PROVIDER_ERROR"


class Conflict(SearchError):
    http_status = status.HTTP_409_CONFLICT
