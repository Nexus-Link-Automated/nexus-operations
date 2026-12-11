# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.urls import path

from plane.nexus.views.features import ProjectFeatureAPIEndpoint, WorkspaceFeatureAPIEndpoint


def project_feature_routes(wrap=lambda view: view, prefix="nexus") -> list:
    """A project's feature switches; also mounted for the web app's session (`plane.nexus.urls.app`)."""
    return [
        path(
            "workspaces/<str:slug>/projects/<uuid:project_id>/features/",
            wrap(ProjectFeatureAPIEndpoint).as_view(http_method_names=["get", "patch"]),
            name=f"{prefix}-project-features",
        ),
    ]


urlpatterns = [
    path(
        "workspaces/<str:slug>/features/",
        WorkspaceFeatureAPIEndpoint.as_view(http_method_names=["get", "patch"]),
        name="nexus-workspace-features",
    ),
    *project_feature_routes(),
]
