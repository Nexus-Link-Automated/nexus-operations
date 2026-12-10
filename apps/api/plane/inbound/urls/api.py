# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Public API (personal access tokens), mounted at /api/v1/."""

from django.urls import path

from plane.inbound import views

from ._routes import routes

urlpatterns = routes(
    {
        "channels": views.InboundChannelListAPIEndpoint,
        "channel": views.InboundChannelDetailAPIEndpoint,
        "rotate": views.InboundChannelRotateAPIEndpoint,
        "test": views.InboundChannelTestAPIEndpoint,
        "poll": views.InboundChannelPollAPIEndpoint,
        "messages": views.InboundChannelMessagesAPIEndpoint,
        "suggestions": views.IntakeSuggestionListAPIEndpoint,
        "apply": views.IntakeSuggestionApplyAPIEndpoint,
        "dismiss": views.IntakeSuggestionDismissAPIEndpoint,
    },
    prefix="api",
)

# The inbound-email webhook: authenticated by its channel's token, so it exists on the public API only.
urlpatterns += [
    path(
        "inbound/email/<uuid:channel_id>/",
        views.InboundEmailWebhookEndpoint.as_view(),
        name="api-inbound-email-webhook",
    ),
    path(
        "inbound/email/<uuid:channel_id>/<str:token>/",
        views.InboundEmailWebhookEndpoint.as_view(),
        name="api-inbound-email-webhook-token",
    ),
]
