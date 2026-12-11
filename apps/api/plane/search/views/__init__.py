# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Every search endpoint twice: `...APIEndpoint` for the public API (tokens), `...AppEndpoint` for the web app."""

from plane.api.views.base import BaseAPIView as PublicBaseAPIView
from plane.app.views.base import BaseAPIView as AppBaseAPIView

from .instance import InstanceSearchBackfillEndpoint, InstanceSearchSettingsEndpoint, InstanceSearchVectorsEndpoint
from .search import WorkspaceAskMixin, WorkspaceSearchMixin, WorkspaceSearchStatusMixin

__all__ = [
    "InstanceSearchBackfillEndpoint",
    "InstanceSearchSettingsEndpoint",
    "InstanceSearchVectorsEndpoint",
]


class WorkspaceSearchAPIEndpoint(WorkspaceSearchMixin, PublicBaseAPIView):
    pass


class WorkspaceSearchAppEndpoint(WorkspaceSearchMixin, AppBaseAPIView):
    pass


class WorkspaceAskAPIEndpoint(WorkspaceAskMixin, PublicBaseAPIView):
    pass


class WorkspaceAskAppEndpoint(WorkspaceAskMixin, AppBaseAPIView):
    pass


class WorkspaceSearchStatusAPIEndpoint(WorkspaceSearchStatusMixin, PublicBaseAPIView):
    pass


class WorkspaceSearchStatusAppEndpoint(WorkspaceSearchStatusMixin, AppBaseAPIView):
    pass
