# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.urls import path

PROJECT = "workspaces/<str:slug>/projects/<uuid:project_id>/"
CHANNELS = PROJECT + "inbound-channels/"
CHANNEL = CHANNELS + "<uuid:channel_id>/"
SUGGESTIONS = PROJECT + "intake-issues/<uuid:issue_id>/suggestions/"
SUGGESTION = SUGGESTIONS + "<uuid:suggestion_id>/"


def routes(views: dict, prefix: str) -> list:
    """The same paths for either mount; `views` maps each route to its endpoint class."""
    return [
        path(CHANNELS, views["channels"].as_view(http_method_names=["get", "post"]), name=f"{prefix}-inbound-channels"),
        path(
            CHANNEL,
            views["channel"].as_view(http_method_names=["get", "patch", "delete"]),
            name=f"{prefix}-inbound-channel",
        ),
        path(
            CHANNEL + "rotate/",
            views["rotate"].as_view(http_method_names=["post"]),
            name=f"{prefix}-inbound-channel-rotate",
        ),
        path(
            CHANNEL + "test/", views["test"].as_view(http_method_names=["post"]), name=f"{prefix}-inbound-channel-test"
        ),
        path(
            CHANNEL + "poll/", views["poll"].as_view(http_method_names=["post"]), name=f"{prefix}-inbound-channel-poll"
        ),
        path(
            CHANNEL + "messages/",
            views["messages"].as_view(http_method_names=["get"]),
            name=f"{prefix}-inbound-channel-messages",
        ),
        path(
            SUGGESTIONS,
            views["suggestions"].as_view(http_method_names=["get", "post"]),
            name=f"{prefix}-intake-suggestions",
        ),
        path(
            SUGGESTION + "apply/",
            views["apply"].as_view(http_method_names=["post"]),
            name=f"{prefix}-intake-suggestion-apply",
        ),
        path(
            SUGGESTION + "dismiss/",
            views["dismiss"].as_view(http_method_names=["post"]),
            name=f"{prefix}-intake-suggestion-dismiss",
        ),
    ]
