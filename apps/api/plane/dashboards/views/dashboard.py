# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""The dashboard endpoints, written once and mounted on the public API and on the web app's session routes.

Workspace admins and members only (guests get 403, as for Plane's analytics and for customers). What each widget
counts is limited further by plane.dashboards.scope.
"""

from functools import cached_property

from django.shortcuts import get_object_or_404
from rest_framework.response import Response

from plane.dashboards import services
from plane.dashboards.scope import ViewerScope, viewer_scope
from plane.db.models import Workspace
from plane.utils.permissions import WorkSpaceAdminPermission

_TRUE = ("1", "true", "yes")


class DashboardMixin:
    permission_classes = [WorkSpaceAdminPermission]

    @cached_property
    def scope(self) -> ViewerScope:
        workspace = get_object_or_404(Workspace, slug=self.kwargs["slug"])
        return viewer_scope(self.request.user, workspace)

    def handle_exception(self, exc):
        if isinstance(exc, services.DashboardError):
            return Response(exc.body(), status=exc.http_status)
        return super().handle_exception(exc)


class DashboardWidgetListMixin(DashboardMixin):
    def get(self, request, slug):
        """The widgets the caller may add, each with its parameters."""
        return Response({"results": [widget.describe() for widget in services.visible_widgets(self.scope)]})


class DashboardWidgetDataMixin(DashboardMixin):
    def get(self, request, slug, key):
        """A widget's data. Query: the widget's parameters (`range`, `date_from`, `date_to`, `project_ids`,
        `group_by`, `limit`), and `refresh=true` to skip the 60-second cache."""
        widget = services.get_widget(self.scope, key)
        raw = {
            name: request.GET.getlist(name) if name == "project_ids" else request.GET.get(name)
            for name in request.GET
            if name != "refresh"
        }
        refresh = (request.GET.get("refresh") or "").lower() in _TRUE
        return Response(services.compute(self.scope, widget, raw, refresh=refresh))


class DashboardLayoutMixin(DashboardMixin):
    def get(self, request, slug):
        """The caller's own layout, or the default one when they have not saved one."""
        return Response(services.get_layout(self.scope))

    def put(self, request, slug):
        """Replace the caller's layout: `{"widgets": [{"id", "widget", "size", "params"}, ...]}`, in display order."""
        if not isinstance(request.data, dict) or "widgets" not in request.data:
            return Response(
                {"error": "The layout is not valid.", "code": "INVALID_LAYOUT", "errors": {"widgets": ["Required."]}},
                status=400,
            )
        return Response(services.save_layout(self.scope, request.data["widgets"]))

    def delete(self, request, slug):
        """Back to the default layout."""
        return Response(services.reset_layout(self.scope))
