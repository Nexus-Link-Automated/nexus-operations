# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""The web app's routes (session cookies), mounted at /api/. Also God mode's price table and the bridge's report."""

from django.urls import path

from plane.usage.endpoints import APP_ENDPOINTS
from plane.usage.views import AgentUsageReportEndpoint, InstanceUsagePriceEndpoint

from ._routes import routes

urlpatterns = routes(APP_ENDPOINTS, prefix="app") + [
    path("instances/usage-prices/", InstanceUsagePriceEndpoint.as_view(), name="instance-usage-prices"),
    path("instances/usage-prices/<uuid:pk>/", InstanceUsagePriceEndpoint.as_view(), name="instance-usage-price"),
    path("internal/agent-usage/", AgentUsageReportEndpoint.as_view(), name="internal-agent-usage"),
]
