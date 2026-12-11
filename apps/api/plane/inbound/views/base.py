# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""What every inbound endpoint shares, whichever way it is authenticated.

Each endpoint is written once as a mixin and mounted twice (`plane.inbound.views`): on the public API (personal access
tokens, for MCP and agents) and on the web app's routes (session cookies), as `plane.coding` does.
"""

from functools import cached_property

from rest_framework.response import Response

from plane.inbound.access import ProjectAccess, project_access
from plane.inbound.exceptions import InboundError
from plane.utils.permissions import WorkspaceUserPermission


class InboundEndpointMixin:
    # Active members of the workspace in the URL; everything finer is `plane.inbound.access`.
    permission_classes = [WorkspaceUserPermission]

    @cached_property
    def access(self) -> ProjectAccess:
        return project_access(self.request.user, self.kwargs["slug"], self.kwargs["project_id"])

    def handle_exception(self, exc):
        if isinstance(exc, InboundError):
            return Response(exc.body(), status=exc.http_status)
        return super().handle_exception(exc)
