# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""plane URL Configuration"""

from django.apps import apps
from django.conf import settings
from django.urls import include, path, re_path
from drf_spectacular.views import (
    SpectacularAPIView,
    SpectacularRedocView,
    SpectacularSwaggerView,
)

handler404 = "plane.app.views.error_404.custom_404_view"

urlpatterns = [
    # The customer portal's own endpoints: only the portal session works there, and it works nowhere else.
    path("api/portal/", include("plane.portal.urls.portal")),
    path("api/", include("plane.app.urls")),
    path("api/public/", include("plane.space.urls")),
    # God mode → Search. Before plane.license's routes, which own the rest of api/instances/.
    path("api/instances/search/", include("plane.search.urls.instance")),
    path("api/instances/", include("plane.license.urls")),
    path("api/v1/", include("plane.api.urls")),
    # Nexus additions: endpoints the paid plans serve. Mounted after Plane's own so they never shadow one.
    path("api/v1/", include("plane.nexus.urls")),
    # The web app's routes for the Nexus screens (customers), the same paths under /api/ with the session cookie.
    path("api/", include("plane.nexus.urls.app")),
    # Coding jobs on work items: the public API (above) and the web app's routes (below).
    path("api/v1/", include("plane.coding.urls.api")),
    path("api/", include("plane.coding.urls.app")),
    # Customer portal settings, contacts and "Reply to customer", for staff.
    path("api/v1/", include("plane.portal.urls.api")),
    path("api/", include("plane.portal.urls.app")),
    # Automation rules: the public API (above) and the web app's routes (below).
    path("api/v1/", include("plane.automation.urls.api")),
    path("api/", include("plane.automation.urls.app")),
    # SLA policies, timers and the report: the public API (above) and the web app's routes (below).
    path("api/v1/", include("plane.sla.urls.api")),
    path("api/", include("plane.sla.urls.app")),
    # Inbound intake: channels and triage suggestions (public API and web app), the email webhook and public forms.
    path("api/v1/", include("plane.inbound.urls.api")),
    path("api/", include("plane.inbound.urls.app")),
    path("api/public/", include("plane.inbound.urls.public")),
    # Usage and caps for coding jobs and agent turns: the same two mounts.
    path("api/v1/", include("plane.usage.urls.api")),
    path("api/", include("plane.usage.urls.app")),
    # Workspace dashboards: the public API and the web app's routes.
    path("api/v1/", include("plane.dashboards.urls.api")),
    path("api/", include("plane.dashboards.urls.app")),
    # Search across the workspace and "ask the workspace": the public API and the web app's routes.
    path("api/v1/", include("plane.search.urls.api")),
    path("api/", include("plane.search.urls.app")),
    # Nexus Messages: the web app's chat, scoped to a workspace like plane.app's routes.
    path("api/workspaces/<str:slug>/chat/", include("plane.chat.urls")),
    # ...and on the public API, for bot members and scripts.
    path("api/v1/workspaces/<str:slug>/chat/", include("plane.chat.urls_api")),
    path("auth/", include("plane.authentication.urls")),
    path("", include("plane.web.urls")),
]

if settings.ENABLE_DRF_SPECTACULAR:
    urlpatterns += [
        path("api/schema/", SpectacularAPIView.as_view(), name="schema"),
        path(
            "api/schema/swagger-ui/",
            SpectacularSwaggerView.as_view(url_name="schema"),
            name="swagger-ui",
        ),
        path(
            "api/schema/redoc/",
            SpectacularRedocView.as_view(url_name="schema"),
            name="redoc",
        ),
    ]

if settings.DEBUG and apps.is_installed("debug_toolbar"):
    try:
        import debug_toolbar

        urlpatterns = [re_path(r"^__debug__/", include(debug_toolbar.urls))] + urlpatterns
    except ImportError:
        pass
