# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.urls import path

SEARCH = "workspaces/<str:slug>/workspace-search/"


def routes(views: dict, prefix: str) -> list:
    """The same paths for either mount; `views` maps each route to its endpoint class."""
    return [
        path(SEARCH, views["search"].as_view(http_method_names=["get"]), name=f"{prefix}-workspace-search"),
        path(SEARCH + "ask/", views["ask"].as_view(http_method_names=["post"]), name=f"{prefix}-workspace-search-ask"),
        path(
            SEARCH + "status/",
            views["status"].as_view(http_method_names=["get"]),
            name=f"{prefix}-workspace-search-status",
        ),
    ]
