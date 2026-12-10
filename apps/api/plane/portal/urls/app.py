# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Staff portal routes for the web app (session cookies), mounted at /api/."""

from plane.nexus.views.base import session_view

from ._routes import routes

urlpatterns = routes(session_view, prefix="portal-app")
