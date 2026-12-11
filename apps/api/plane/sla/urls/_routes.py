# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.urls import path

WORKSPACE = "workspaces/<str:slug>/"
POLICIES = WORKSPACE + "sla-policies/"
SLA = WORKSPACE + "sla/"
PROJECT = WORKSPACE + "projects/<uuid:project_id>/"


def routes(views: dict, prefix: str) -> list:
    """The same paths for either mount; `views` maps each endpoint name to its class."""

    def view(name, methods):
        return views[name].as_view(http_method_names=methods)

    return [
        path(POLICIES, view("PolicyList", ["get", "post"]), name=f"{prefix}-sla-policies"),
        path(POLICIES + "reorder/", view("PolicyReorder", ["post"]), name=f"{prefix}-sla-policies-reorder"),
        path(
            POLICIES + "<uuid:policy_id>/",
            view("PolicyDetail", ["get", "patch", "delete"]),
            name=f"{prefix}-sla-policy",
        ),
        path(SLA + "timers/", view("TimerList", ["get"]), name=f"{prefix}-sla-timers"),
        path(SLA + "timers/<uuid:timer_id>/", view("TimerDetail", ["get"]), name=f"{prefix}-sla-timer"),
        path(SLA + "report/", view("Report", ["get"]), name=f"{prefix}-sla-report"),
        path(SLA + "report/export/", view("ReportExport", ["get"]), name=f"{prefix}-sla-report-export"),
        path(
            PROJECT + "work-items/<uuid:issue_id>/sla/",
            view("WorkItemTimers", ["get"]),
            name=f"{prefix}-sla-work-item-timers",
        ),
        path(PROJECT + "sla-badges/", view("ProjectBadges", ["get"]), name=f"{prefix}-sla-project-badges"),
    ]
