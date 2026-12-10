# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Errors the inbound services raise. The views turn each into `{"error": ..., "code": ...}` with its status."""

from rest_framework import status


class InboundError(Exception):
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


class BadRequest(InboundError):
    pass


class Unauthorized(InboundError):
    http_status = status.HTTP_401_UNAUTHORIZED


class Forbidden(InboundError):
    http_status = status.HTTP_403_FORBIDDEN


class NotFound(InboundError):
    http_status = status.HTTP_404_NOT_FOUND


class Conflict(InboundError):
    http_status = status.HTTP_409_CONFLICT


class TooMany(InboundError):
    http_status = status.HTTP_429_TOO_MANY_REQUESTS


class TooLarge(InboundError):
    http_status = status.HTTP_413_REQUEST_ENTITY_TOO_LARGE
