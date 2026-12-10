# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""The refusal a start over a monthly cap gets: `{"error", "code": "USAGE_CAP_REACHED", "cap": {...}}`, 403.

It is a `CodingError`, so the coding endpoints (and anything else that turns those into answers) answer it as is.
"""

from rest_framework import status

from plane.coding.exceptions import CodingError

USAGE_CAP_REACHED = "USAGE_CAP_REACHED"


class UsageCapReached(CodingError):
    http_status = status.HTTP_403_FORBIDDEN
    code = USAGE_CAP_REACHED

    def __init__(self, message: str, cap: dict):
        super().__init__(message, extra={"cap": cap})
        self.cap = cap
