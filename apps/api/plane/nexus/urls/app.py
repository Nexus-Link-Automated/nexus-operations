# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""The web app's Nexus routes (session cookies), mounted at /api/ after plane.app's own.

Only the feature groups the web app has screens for are mounted here; each serves the public-API view through
`session_view`, so both mounts answer alike.
"""

from plane.nexus.views.base import session_view

from .page import collection_routes
from .work_item import worklog_routes

urlpatterns = [
    *worklog_routes(session_view, prefix="nexus-app"),
    *collection_routes(session_view, prefix="nexus-app"),
]
