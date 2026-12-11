# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""URL routes for the release feature group (releases, milestones, initiatives).

The same paths are mounted twice: under /api/v1/ for personal access tokens (`urlpatterns`), and under /api/ for the
web app's session (`plane.nexus.urls.app`), as the customer group does.
"""

from collections.abc import Callable

from django.urls import path

from plane.nexus.views.release import (
    InitiativeDetailAPIEndpoint,
    InitiativeListCreateAPIEndpoint,
    InitiativeProjectAPIEndpoint,
    InitiativeWorkItemAPIEndpoint,
    MilestoneDetailAPIEndpoint,
    MilestoneListCreateAPIEndpoint,
    MilestoneWorkItemAPIEndpoint,
    ReleaseChangelogAPIEndpoint,
    ReleaseChangelogGenerateAPIEndpoint,
    ReleaseDetailAPIEndpoint,
    ReleaseItemLabelAPIEndpoint,
    ReleaseLabelDetailAPIEndpoint,
    ReleaseLabelListCreateAPIEndpoint,
    ReleaseListCreateAPIEndpoint,
    ReleaseTagDetailAPIEndpoint,
    ReleaseTagListCreateAPIEndpoint,
    ReleaseWorkItemAPIEndpoint,
)

WS = "workspaces/<str:slug>/"
LIST = ["get", "post"]
DETAIL = ["get", "patch", "delete"]
LINKS = ["get", "post", "delete"]


def routes(wrap: Callable[[type], type] = lambda view: view, prefix: str = "nexus") -> list:
    """Every release, milestone and initiative route; `wrap` turns each public-API view into the one this mount
    serves."""
    return [
        # releases: labels and tags first, so their literal segments read clearly
        path(
            f"{WS}releases/labels/",
            wrap(ReleaseLabelListCreateAPIEndpoint).as_view(http_method_names=LIST),
            name=f"{prefix}-release-labels",
        ),
        path(
            f"{WS}releases/labels/<uuid:label_id>/",
            wrap(ReleaseLabelDetailAPIEndpoint).as_view(http_method_names=DETAIL),
            name=f"{prefix}-release-label-detail",
        ),
        path(
            f"{WS}releases/tags/",
            wrap(ReleaseTagListCreateAPIEndpoint).as_view(http_method_names=LIST),
            name=f"{prefix}-release-tags",
        ),
        path(
            f"{WS}releases/tags/<uuid:tag_id>/",
            wrap(ReleaseTagDetailAPIEndpoint).as_view(http_method_names=DETAIL),
            name=f"{prefix}-release-tag-detail",
        ),
        path(
            f"{WS}releases/",
            wrap(ReleaseListCreateAPIEndpoint).as_view(http_method_names=LIST),
            name=f"{prefix}-releases",
        ),
        path(
            f"{WS}releases/<uuid:release_id>/",
            wrap(ReleaseDetailAPIEndpoint).as_view(http_method_names=DETAIL),
            name=f"{prefix}-release-detail",
        ),
        path(
            f"{WS}releases/<uuid:release_id>/changelog/",
            wrap(ReleaseChangelogAPIEndpoint).as_view(http_method_names=["get", "patch"]),
            name=f"{prefix}-release-changelog",
        ),
        path(
            f"{WS}releases/<uuid:release_id>/changelog/generate/",
            wrap(ReleaseChangelogGenerateAPIEndpoint).as_view(http_method_names=["post"]),
            name=f"{prefix}-release-changelog-generate",
        ),
        path(
            f"{WS}releases/<uuid:release_id>/labels/",
            wrap(ReleaseItemLabelAPIEndpoint).as_view(http_method_names=LINKS),
            name=f"{prefix}-release-item-labels",
        ),
        path(
            f"{WS}releases/<uuid:release_id>/work-items/",
            wrap(ReleaseWorkItemAPIEndpoint).as_view(http_method_names=LINKS),
            name=f"{prefix}-release-work-items",
        ),
        # milestones (project-scoped)
        path(
            f"{WS}projects/<uuid:project_id>/milestones/",
            wrap(MilestoneListCreateAPIEndpoint).as_view(http_method_names=LIST),
            name=f"{prefix}-milestones",
        ),
        path(
            f"{WS}projects/<uuid:project_id>/milestones/<uuid:milestone_id>/",
            wrap(MilestoneDetailAPIEndpoint).as_view(http_method_names=DETAIL),
            name=f"{prefix}-milestone-detail",
        ),
        path(
            f"{WS}projects/<uuid:project_id>/milestones/<uuid:milestone_id>/work-items/",
            wrap(MilestoneWorkItemAPIEndpoint).as_view(http_method_names=LINKS),
            name=f"{prefix}-milestone-work-items",
        ),
        # initiatives
        path(
            f"{WS}initiatives/",
            wrap(InitiativeListCreateAPIEndpoint).as_view(http_method_names=LIST),
            name=f"{prefix}-initiatives",
        ),
        path(
            f"{WS}initiatives/<uuid:initiative_id>/",
            wrap(InitiativeDetailAPIEndpoint).as_view(http_method_names=DETAIL),
            name=f"{prefix}-initiative-detail",
        ),
        path(
            f"{WS}initiatives/<uuid:initiative_id>/projects/",
            wrap(InitiativeProjectAPIEndpoint).as_view(http_method_names=LINKS),
            name=f"{prefix}-initiative-projects",
        ),
        path(
            f"{WS}initiatives/<uuid:initiative_id>/work-items/",
            wrap(InitiativeWorkItemAPIEndpoint).as_view(http_method_names=LINKS),
            name=f"{prefix}-initiative-work-items",
        ),
    ]


urlpatterns = routes()
