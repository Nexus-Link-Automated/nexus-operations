# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""What every chat endpoint shares, whichever way it is authenticated: the workspace check, the rate limits, the
error bodies, and the queryset annotations.

Each endpoint is written once, as a mixin, and mounted on the web app's routes (`ChatBaseEndpoint`, session cookies,
`plane.chat.urls`) and, for most of them, on the public API as well (`ChatPublicEndpoint`, personal access tokens,
`plane.chat.urls_api`), the way `plane.coding` does it. Both run the same code, so the permissions, rate limits,
sanitising, gateway events and notifications are the same whichever way a request comes in.
"""

import math
from functools import cached_property

from django.core.exceptions import ValidationError as DjangoValidationError
from django.db.models import Case, Count, IntegerField, OuterRef, Q, Subquery, Value, When
from django.db.models.functions import Coalesce
from rest_framework import status
from rest_framework.exceptions import Throttled
from rest_framework.response import Response

from plane.api.views.base import BaseAPIView as PublicBaseAPIView
from plane.app.permissions.workspace import WorkspaceUserPermission
from plane.app.views.base import BaseAPIView
from plane.chat.exceptions import Forbidden
from plane.chat.models import ChannelMember, Message
from plane.chat.permissions import get_visible_channel, workspace_role
from plane.chat.throttles import chat_throttles
from plane.db.models import APIToken, Workspace
from plane.db.models.api import AGENT_SESSION_TOKEN_LABEL


def _count(queryset, group_by):
    """A correlated COUNT(*) of `queryset` (already filtered on an OuterRef), 0 when nothing matches."""
    counted = queryset.order_by().values(group_by).annotate(n=Count("pk")).values("n")[:1]
    return Coalesce(Subquery(counted, output_field=IntegerField()), Value(0))


def annotate_channels(queryset, user):
    """Add what `ChannelSerializer` reads for this caller, in a fixed number of queries.

    `queryset` must already carry `is_member` (see `permissions.visible_channels`).
    """
    mine = ChannelMember.objects.filter(channel=OuterRef("pk"), user=user)
    top_level = Message.objects.filter(channel=OuterRef("pk"), parent__isnull=True)
    queryset = queryset.annotate(
        my_role=Subquery(mine.values("role")[:1]),
        last_read_message_id=Subquery(mine.values("last_read_message_id")[:1]),
        last_read_at=Subquery(mine.values("last_read_message__created_at")[:1]),
        member_count=_count(ChannelMember.objects.filter(channel=OuterRef("pk")), "channel"),
        last_message_at=Subquery(top_level.order_by("-created_at").values("created_at")[:1]),
    )
    # Unread: top-level, not removed, not mine, not an agent's reply it is still writing, and after my read cursor in
    # (created_at, id) order.
    unread = top_level.filter(removed_at__isnull=True, agent_streaming=False).exclude(sender=user)
    after_cursor = unread.filter(
        Q(created_at__gt=OuterRef("last_read_at"))
        | Q(created_at=OuterRef("last_read_at"), id__gt=OuterRef("last_read_message_id"))
    )
    return queryset.annotate(
        unread_count=Case(
            When(is_member=False, then=Value(0)),
            When(last_read_at__isnull=True, then=_count(unread, "channel")),
            default=_count(after_cursor, "channel"),
            output_field=IntegerField(),
        )
    )


def annotate_messages(queryset):
    """Add the thread summary `MessageSerializer` reads: how many replies, and when the last one came.

    Removed replies don't count. They stay in the thread's pages as tombstones, so they remain valid cursors.
    """
    replies = Message.objects.filter(parent=OuterRef("pk"), removed_at__isnull=True)
    return queryset.annotate(
        reply_count=_count(replies, "parent"),
        last_reply_at=Subquery(replies.order_by("-created_at").values("created_at")[:1]),
    )


class ChatEndpointMixin:
    """Only for active members of the workspace in the URL (403 otherwise)."""

    permission_classes = [WorkspaceUserPermission]
    # HTTP method -> the `settings.CHAT_RATE_LIMITS` limit that applies to it, on top of the default throttles.
    rate_limits = {}

    def get_throttles(self):
        throttles = super().get_throttles()
        limit = self.rate_limits.get(self.request.method)
        return throttles + chat_throttles(limit) if limit else throttles

    @cached_property
    def role(self):
        return workspace_role(self.request.user, self.workspace_slug)

    @cached_property
    def workspace(self):
        return Workspace.objects.get(slug=self.workspace_slug)

    def get_channel(self, channel_id):
        """The channel if the caller can see it (404 otherwise), with their `membership` or None."""
        return get_visible_channel(self.request.user, self.workspace_slug, self.role, channel_id)

    def handle_exception(self, exc):
        # The models raise Django's ValidationError for rules they enforce (a DM's member set, a reply's
        # parent). plane.app's base turns that into a generic 400; keep the model's message instead.
        if isinstance(exc, DjangoValidationError):
            return Response({"error": " ".join(exc.messages)}, status=status.HTTP_400_BAD_REQUEST)
        # Plane's exception handler answers a throttle with a sign-in error code; say what happened instead.
        if isinstance(exc, Throttled):
            wait = math.ceil(exc.wait) if exc.wait is not None else None
            response = Response(
                {"error": "Too many requests. Wait a moment and try again.", "retry_after": wait},
                status=status.HTTP_429_TOO_MANY_REQUESTS,
            )
            if wait is not None:
                response["Retry-After"] = str(wait)
            return response
        return super().handle_exception(exc)


class ChatBaseEndpoint(ChatEndpointMixin, BaseAPIView):
    """The web app's routes: session-authenticated."""


class ChatPublicEndpoint(ChatEndpointMixin, PublicBaseAPIView):
    """The public API's routes (/api/v1/): personal access tokens, bot members' tokens included.

    Never an in-app agent's session token. That agent works from text anyone in the workspace can write (the channel
    it was mentioned in, say), so with these routes that text could have it read the person's DMs and private channels
    and post, edit or remove messages in their name. The agent gets the conversation it answers from the bridge, and
    posts its reply as itself (`plane.chat.agent_replies`).
    """

    def check_permissions(self, request):
        super().check_permissions(request)
        token = request.auth
        if isinstance(token, str) and APIToken.objects.filter(token=token, label=AGENT_SESSION_TOKEN_LABEL).exists():
            raise Forbidden("An agent session cannot use Nexus Messages.", code="AGENT_SESSION_NOT_ALLOWED")
