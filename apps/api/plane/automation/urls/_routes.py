# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.urls import path

WORKSPACE = "workspaces/<str:slug>/"
PROJECT_RULES = WORKSPACE + "projects/<uuid:project_id>/automations/"
WORKSPACE_RULES = WORKSPACE + "automations/"


def _rules(views: dict, base: str, prefix: str, label: str) -> list:
    rule = base + "<uuid:rule_id>/"
    return [
        path(base, views["RuleList"].as_view(http_method_names=["get", "post"]), name=f"{prefix}-{label}-automations"),
        path(
            base + "test/",
            views["DraftTest"].as_view(http_method_names=["post"]),
            name=f"{prefix}-{label}-automation-draft-test",
        ),
        path(
            rule,
            views["RuleDetail"].as_view(http_method_names=["get", "patch", "delete"]),
            name=f"{prefix}-{label}-automation",
        ),
        path(
            rule + "test/",
            views["RuleTest"].as_view(http_method_names=["post"]),
            name=f"{prefix}-{label}-automation-test",
        ),
        path(
            rule + "run/", views["RuleRun"].as_view(http_method_names=["post"]), name=f"{prefix}-{label}-automation-run"
        ),
        path(
            rule + "runs/",
            views["RunList"].as_view(http_method_names=["get"]),
            name=f"{prefix}-{label}-automation-runs",
        ),
        path(
            rule + "runs/<uuid:run_id>/",
            views["RunDetail"].as_view(http_method_names=["get"]),
            name=f"{prefix}-{label}-automation-run-detail",
        ),
    ]


def routes(views: dict, prefix: str) -> list:
    """The same paths for either mount; `views` maps each endpoint name to its class."""
    return [
        *_rules(views, PROJECT_RULES, prefix, "project"),
        *_rules(views, WORKSPACE_RULES, prefix, "workspace"),
        path(
            WORKSPACE + "automation-types/",
            views["Types"].as_view(http_method_names=["get"]),
            name=f"{prefix}-automation-types",
        ),
    ]


NAMES = ("RuleList", "RuleDetail", "RuleTest", "DraftTest", "RuleRun", "RunList", "RunDetail", "Types")
