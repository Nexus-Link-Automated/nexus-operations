# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Errors the automation services raise. The views turn each into `{"error": ..., "code": ...}` with its status."""

from rest_framework import status


class AutomationError(Exception):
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


class Forbidden(AutomationError):
    http_status = status.HTTP_403_FORBIDDEN


class NotFound(AutomationError):
    http_status = status.HTTP_404_NOT_FOUND


class Conflict(AutomationError):
    http_status = status.HTTP_409_CONFLICT


class TooMany(AutomationError):
    http_status = status.HTTP_429_TOO_MANY_REQUESTS


class InvalidRule(AutomationError):
    """A trigger, condition or action that does not fit its schema or names something out of the rule's reach.
    `errors` maps each place (`trigger`, `conditions`, `actions[1].config.state_id`, ...) to what is wrong."""

    code = "INVALID_RULE"

    def __init__(self, errors: dict):
        super().__init__("The rule is not valid.", extra={"errors": errors})
        self.errors = errors


class ActionFailed(Exception):
    """An action could not do its work. The message goes into the run's log, so it must not hold secrets."""
