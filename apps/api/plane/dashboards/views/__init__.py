# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Every dashboard endpoint twice: `...APIEndpoint` for the public API, `...AppEndpoint` for the web app."""

from plane.api.views.base import BaseAPIView as PublicBaseAPIView
from plane.app.views.base import BaseAPIView as AppBaseAPIView

from .dashboard import DashboardLayoutMixin, DashboardWidgetDataMixin, DashboardWidgetListMixin


class DashboardWidgetListAPIEndpoint(DashboardWidgetListMixin, PublicBaseAPIView):
    pass


class DashboardWidgetDataAPIEndpoint(DashboardWidgetDataMixin, PublicBaseAPIView):
    pass


class DashboardLayoutAPIEndpoint(DashboardLayoutMixin, PublicBaseAPIView):
    pass


class DashboardWidgetListAppEndpoint(DashboardWidgetListMixin, AppBaseAPIView):
    pass


class DashboardWidgetDataAppEndpoint(DashboardWidgetDataMixin, AppBaseAPIView):
    pass


class DashboardLayoutAppEndpoint(DashboardLayoutMixin, AppBaseAPIView):
    pass
