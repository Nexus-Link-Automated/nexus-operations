# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Nexus Messages on the public API (personal access tokens), mounted at /api/v1/workspaces/<str:slug>/chat/.

The same paths and views as the web app's (`plane.chat.urls`), for what a bot member or a script needs: channels,
membership, DMs, messages and threads, read cursors and search. Agents in channels and agent DMs, guests' DM access,
attachments, work items from messages, and the gateway's access list stay on the web app's routes.
"""

from django.urls import path

from plane.chat.urls import CHANNEL
from plane.chat.views import (
    ChannelAPIEndpoint,
    ChannelArchiveAPIEndpoint,
    ChannelDetailAPIEndpoint,
    ChannelJoinAPIEndpoint,
    ChannelLeaveAPIEndpoint,
    ChannelMemberAPIEndpoint,
    ChannelMemberDetailAPIEndpoint,
    ChannelReadAPIEndpoint,
    ChatMeAPIEndpoint,
    DirectMessageAPIEndpoint,
    MessageAPIEndpoint,
    MessageDetailAPIEndpoint,
    MessageReplyAPIEndpoint,
    MessageSearchAPIEndpoint,
)

urlpatterns = [
    path("me/", ChatMeAPIEndpoint.as_view(), name="api-chat-me"),
    path("channels/", ChannelAPIEndpoint.as_view(), name="api-chat-channels"),
    path("dms/", DirectMessageAPIEndpoint.as_view(), name="api-chat-dms"),
    path("search/", MessageSearchAPIEndpoint.as_view(), name="api-chat-search"),
    path(CHANNEL, ChannelDetailAPIEndpoint.as_view(), name="api-chat-channel"),
    path(f"{CHANNEL}archive/", ChannelArchiveAPIEndpoint.as_view(), name="api-chat-channel-archive"),
    path(f"{CHANNEL}join/", ChannelJoinAPIEndpoint.as_view(), name="api-chat-channel-join"),
    path(f"{CHANNEL}leave/", ChannelLeaveAPIEndpoint.as_view(), name="api-chat-channel-leave"),
    path(f"{CHANNEL}read/", ChannelReadAPIEndpoint.as_view(), name="api-chat-channel-read"),
    path(f"{CHANNEL}members/", ChannelMemberAPIEndpoint.as_view(), name="api-chat-channel-members"),
    path(
        f"{CHANNEL}members/<uuid:user_id>/",
        ChannelMemberDetailAPIEndpoint.as_view(),
        name="api-chat-channel-member",
    ),
    path(f"{CHANNEL}messages/", MessageAPIEndpoint.as_view(), name="api-chat-messages"),
    path(f"{CHANNEL}messages/<uuid:message_id>/", MessageDetailAPIEndpoint.as_view(), name="api-chat-message"),
    path(
        f"{CHANNEL}messages/<uuid:message_id>/replies/",
        MessageReplyAPIEndpoint.as_view(),
        name="api-chat-message-replies",
    ),
]
