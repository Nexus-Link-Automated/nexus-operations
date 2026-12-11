# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""The web app's Nexus routes (session cookies), mounted at /api/ after plane.app's own.

Only the feature groups the web app has screens for are mounted here; each serves the public-API view through
`session_view`, so both mounts answer alike.
"""

from plane.nexus.views.base import session_view

from .customer import routes as customer_routes
from .features import project_feature_routes
from .page import collection_routes
from .release import routes as release_routes
from .work_item import relation_routes, worklog_routes
from .work_item_type import app_routes as work_item_type_routes

urlpatterns = [
    *customer_routes(session_view, prefix="nexus-app"),
    # Work item types, custom properties and values, templates and relation definitions.
    *work_item_type_routes(session_view),
    *relation_routes(session_view, prefix="nexus-app"),
    *project_feature_routes(session_view, prefix="nexus-app"),
    # Initiatives, releases and milestones.
    *release_routes(session_view, prefix="nexus-app"),
    # Time tracking and page collections.
    *worklog_routes(session_view, prefix="nexus-app"),
    *collection_routes(session_view, prefix="nexus-app"),
]
