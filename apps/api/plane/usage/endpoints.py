# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Every usage endpoint twice: `...APIEndpoint` for the public API, `...AppEndpoint` for the web app."""

from plane.api.views.base import BaseAPIView as PublicBaseAPIView
from plane.app.views.base import BaseAPIView as AppBaseAPIView

from .views import (
    CodingJobUsageMixin,
    MyUsageMixin,
    UsageCapDetailMixin,
    UsageCapListMixin,
    UsageRecordListMixin,
    UsageSummaryMixin,
)

MIXINS = {
    "summary": UsageSummaryMixin,
    "me": MyUsageMixin,
    "records": UsageRecordListMixin,
    "caps": UsageCapListMixin,
    "cap": UsageCapDetailMixin,
    "job": CodingJobUsageMixin,
}


def _mount(base, suffix: str) -> dict:
    return {key: type(f"{mixin.__name__[:-5]}{suffix}", (mixin, base), {}) for key, mixin in MIXINS.items()}


API_ENDPOINTS = _mount(PublicBaseAPIView, "APIEndpoint")
APP_ENDPOINTS = _mount(AppBaseAPIView, "AppEndpoint")
