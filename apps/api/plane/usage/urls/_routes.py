# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.urls import path

USAGE = "workspaces/<str:slug>/usage/"
JOB = "workspaces/<str:slug>/projects/<uuid:project_id>/work-items/<uuid:issue_id>/coding-jobs/<uuid:job_id>/"


def routes(views: dict, prefix: str) -> list:
    """The same paths for either mount; `views` maps each route to its endpoint class."""
    return [
        path(USAGE + "summary/", views["summary"].as_view(http_method_names=["get"]), name=f"{prefix}-usage-summary"),
        path(USAGE + "me/", views["me"].as_view(http_method_names=["get"]), name=f"{prefix}-usage-me"),
        path(USAGE + "records/", views["records"].as_view(http_method_names=["get"]), name=f"{prefix}-usage-records"),
        path(USAGE + "caps/", views["caps"].as_view(http_method_names=["get", "post"]), name=f"{prefix}-usage-caps"),
        path(
            USAGE + "caps/<uuid:cap_id>/",
            views["cap"].as_view(http_method_names=["get", "patch", "delete"]),
            name=f"{prefix}-usage-cap",
        ),
        path(JOB + "usage/", views["job"].as_view(http_method_names=["get"]), name=f"{prefix}-coding-job-usage"),
    ]
