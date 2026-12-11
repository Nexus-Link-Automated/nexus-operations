# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Every inbound endpoint twice: `...APIEndpoint` for the public API, `...AppEndpoint` for the web app."""

from plane.api.views.base import BaseAPIView as PublicBaseAPIView
from plane.app.views.base import BaseAPIView as AppBaseAPIView

from .channel import (
    InboundChannelListMixin,
    InboundChannelDetailMixin,
    InboundChannelRotateMixin,
    InboundChannelTestMixin,
    InboundChannelPollMixin,
    InboundChannelMessagesMixin,
)
from .public import InboundEmailWebhookEndpoint, PublicFormEndpoint, PublicFormSubmitEndpoint
from .suggestion import (
    IntakeSuggestionListMixin,
    IntakeSuggestionApplyMixin,
    IntakeSuggestionDismissMixin,
)

__all__ = ["InboundEmailWebhookEndpoint", "PublicFormEndpoint", "PublicFormSubmitEndpoint"]


class InboundChannelListAPIEndpoint(InboundChannelListMixin, PublicBaseAPIView):
    pass


class InboundChannelListAppEndpoint(InboundChannelListMixin, AppBaseAPIView):
    pass


class InboundChannelDetailAPIEndpoint(InboundChannelDetailMixin, PublicBaseAPIView):
    pass


class InboundChannelDetailAppEndpoint(InboundChannelDetailMixin, AppBaseAPIView):
    pass


class InboundChannelRotateAPIEndpoint(InboundChannelRotateMixin, PublicBaseAPIView):
    pass


class InboundChannelRotateAppEndpoint(InboundChannelRotateMixin, AppBaseAPIView):
    pass


class InboundChannelTestAPIEndpoint(InboundChannelTestMixin, PublicBaseAPIView):
    pass


class InboundChannelTestAppEndpoint(InboundChannelTestMixin, AppBaseAPIView):
    pass


class InboundChannelPollAPIEndpoint(InboundChannelPollMixin, PublicBaseAPIView):
    pass


class InboundChannelPollAppEndpoint(InboundChannelPollMixin, AppBaseAPIView):
    pass


class InboundChannelMessagesAPIEndpoint(InboundChannelMessagesMixin, PublicBaseAPIView):
    pass


class InboundChannelMessagesAppEndpoint(InboundChannelMessagesMixin, AppBaseAPIView):
    pass


class IntakeSuggestionListAPIEndpoint(IntakeSuggestionListMixin, PublicBaseAPIView):
    pass


class IntakeSuggestionListAppEndpoint(IntakeSuggestionListMixin, AppBaseAPIView):
    pass


class IntakeSuggestionApplyAPIEndpoint(IntakeSuggestionApplyMixin, PublicBaseAPIView):
    pass


class IntakeSuggestionApplyAppEndpoint(IntakeSuggestionApplyMixin, AppBaseAPIView):
    pass


class IntakeSuggestionDismissAPIEndpoint(IntakeSuggestionDismissMixin, PublicBaseAPIView):
    pass


class IntakeSuggestionDismissAppEndpoint(IntakeSuggestionDismissMixin, AppBaseAPIView):
    pass
