# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""The web app's routes (session cookies), mounted at /api/."""

from plane.inbound import views

from ._routes import routes

urlpatterns = routes(
    {
        "channels": views.InboundChannelListAppEndpoint,
        "channel": views.InboundChannelDetailAppEndpoint,
        "rotate": views.InboundChannelRotateAppEndpoint,
        "test": views.InboundChannelTestAppEndpoint,
        "poll": views.InboundChannelPollAppEndpoint,
        "messages": views.InboundChannelMessagesAppEndpoint,
        "suggestions": views.IntakeSuggestionListAppEndpoint,
        "apply": views.IntakeSuggestionApplyAppEndpoint,
        "dismiss": views.IntakeSuggestionDismissAppEndpoint,
    },
    prefix="app",
)
