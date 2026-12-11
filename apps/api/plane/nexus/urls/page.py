# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""URL routes for the page feature group, mounted under /api/v1/.

Collections and work item ↔ page links are also mounted under /api/ for the web app's session
(`plane.nexus.urls.app`), through `collection_routes`, as the customer routes are. Pages themselves are not: the web
app has its own page routes there.
"""

from collections.abc import Callable

from django.urls import path

from plane.nexus.views.page import (
    CollectionDetailEndpoint,
    CollectionListEndpoint,
    CollectionMemberDetailEndpoint,
    CollectionMemberListEndpoint,
    CollectionPageDetailEndpoint,
    CollectionPageListEndpoint,
    CollectionPageSearchEndpoint,
    ProjectPageCollectionsEndpoint,
    NexusEstimatePointDetailEndpoint,
    NexusEstimatePointListCreateEndpoint,
    NexusProjectEstimateEndpoint,
    ProjectPageArchiveEndpoint,
    ProjectPageDetailEndpoint,
    ProjectPageListEndpoint,
    WorkItemPageDetailEndpoint,
    WorkItemPageEndpoint,
    WorkspacePageArchiveEndpoint,
    WorkspacePageDetailEndpoint,
    WorkspacePageListEndpoint,
)

WS = "workspaces/<str:slug>/"
PROJECT = WS + "projects/<uuid:project_id>/"
COLLECTION = WS + "collections/<uuid:collection_id>/"


def collection_routes(wrap: Callable[[type], type] = lambda view: view, prefix: str = "nexus") -> list:
    """Work item ↔ page links and collections; `wrap` turns each public-API view into the one this mount serves."""
    return [
        # Work item ↔ page links
        path(
            PROJECT + "work-items/<uuid:work_item_id>/pages/",
            wrap(WorkItemPageEndpoint).as_view(http_method_names=["get", "post"]),
            name=f"{prefix}-work-item-pages",
        ),
        path(
            PROJECT + "work-items/<uuid:work_item_id>/pages/<uuid:work_item_page_id>/",
            wrap(WorkItemPageDetailEndpoint).as_view(http_method_names=["get", "delete"]),
            name=f"{prefix}-work-item-page",
        ),
        # Collections
        path(
            WS + "collections/",
            wrap(CollectionListEndpoint).as_view(http_method_names=["get", "post"]),
            name=f"{prefix}-collections",
        ),
        path(
            COLLECTION,
            wrap(CollectionDetailEndpoint).as_view(http_method_names=["get", "patch", "delete"]),
            name=f"{prefix}-collection",
        ),
        path(
            COLLECTION + "members/",
            wrap(CollectionMemberListEndpoint).as_view(http_method_names=["get", "post"]),
            name=f"{prefix}-collection-members",
        ),
        path(
            COLLECTION + "members/<uuid:member_id>/",
            wrap(CollectionMemberDetailEndpoint).as_view(http_method_names=["patch", "delete"]),
            name=f"{prefix}-collection-member",
        ),
        path(
            COLLECTION + "pages/",
            wrap(CollectionPageListEndpoint).as_view(http_method_names=["get", "post"]),
            name=f"{prefix}-collection-pages",
        ),
        path(
            COLLECTION + "pages-search/",
            wrap(CollectionPageSearchEndpoint).as_view(http_method_names=["get"]),
            name=f"{prefix}-collection-pages-search",
        ),
        path(
            COLLECTION + "pages/<uuid:page_collection_id>/",
            wrap(CollectionPageDetailEndpoint).as_view(http_method_names=["patch", "delete"]),
            name=f"{prefix}-collection-page",
        ),
        path(
            PROJECT + "page-collections/",
            wrap(ProjectPageCollectionsEndpoint).as_view(http_method_names=["get"]),
            name=f"{prefix}-project-page-collections",
        ),
    ]


urlpatterns = [
    # Workspace (wiki) pages
    path(WS + "pages/", WorkspacePageListEndpoint.as_view(http_method_names=["get", "post"]), name="nexus-ws-pages"),
    path(
        WS + "pages/<uuid:page_id>/",
        WorkspacePageDetailEndpoint.as_view(http_method_names=["get", "put", "patch", "delete"]),
        name="nexus-ws-page",
    ),
    path(
        WS + "pages/<uuid:page_id>/archive/",
        WorkspacePageArchiveEndpoint.as_view(http_method_names=["post", "delete"]),
        name="nexus-ws-page-archive",
    ),
    # Project pages
    path(
        PROJECT + "pages/",
        ProjectPageListEndpoint.as_view(http_method_names=["get", "post"]),
        name="nexus-project-pages",
    ),
    path(
        PROJECT + "pages/<uuid:page_id>/",
        ProjectPageDetailEndpoint.as_view(http_method_names=["get", "put", "patch", "delete"]),
        name="nexus-project-page",
    ),
    path(
        PROJECT + "pages/<uuid:page_id>/archive/",
        ProjectPageArchiveEndpoint.as_view(http_method_names=["post", "delete"]),
        name="nexus-project-page-archive",
    ),
    *collection_routes(),
    # Estimates: CE's own public views, which CE leaves unregistered
    path(
        PROJECT + "estimates/",
        NexusProjectEstimateEndpoint.as_view(http_method_names=["get", "post", "patch", "delete"]),
        name="nexus-project-estimate",
    ),
    path(
        PROJECT + "estimates/<uuid:estimate_id>/estimate-points/",
        NexusEstimatePointListCreateEndpoint.as_view(http_method_names=["get", "post"]),
        name="nexus-estimate-points",
    ),
    path(
        PROJECT + "estimates/<uuid:estimate_id>/estimate-points/<uuid:estimate_point_id>/",
        NexusEstimatePointDetailEndpoint.as_view(http_method_names=["patch", "delete"]),
        name="nexus-estimate-point",
    ),
]
