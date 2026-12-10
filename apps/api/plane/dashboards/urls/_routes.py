# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.urls import path

DASHBOARD = "workspaces/<str:slug>/dashboard/"


def routes(views: dict, prefix: str) -> list:
    """The same paths for either mount; `views` maps each route to its endpoint class."""
    return [
        path(
            DASHBOARD + "widgets/",
            views["widgets"].as_view(http_method_names=["get"]),
            name=f"{prefix}-dashboard-widgets",
        ),
        path(
            DASHBOARD + "widgets/<str:key>/",
            views["data"].as_view(http_method_names=["get"]),
            name=f"{prefix}-dashboard-widget-data",
        ),
        path(
            DASHBOARD + "layout/",
            views["layout"].as_view(http_method_names=["get", "put", "delete"]),
            name=f"{prefix}-dashboard-layout",
        ),
    ]
