# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""A project's inbound channels: project admins list, add, change, test and remove them."""

from django.utils import timezone
from rest_framework import status
from rest_framework.response import Response

from plane.inbound import channels, imap
from plane.inbound.exceptions import BadRequest, NotFound
from plane.inbound.models import ChannelKind, InboundChannel, InboundMessage
from plane.inbound.serializers import ChannelInputSerializer, channel_payload, message_payload
from plane.inbound.triage import llm_configured

from .base import InboundEndpointMixin

MESSAGES_PAGE = 50


class _ChannelMixin(InboundEndpointMixin):
    def channel(self) -> InboundChannel:
        found = InboundChannel.objects.filter(project=self.access.project, pk=self.kwargs["channel_id"]).first()
        if found is None:
            raise NotFound("Channel not found.")
        return found

    def validated(self, partial: bool) -> dict:
        serializer = ChannelInputSerializer(data=self.request.data, partial=partial)
        if not serializer.is_valid():
            raise BadRequest("The request is not valid.", extra={"errors": serializer.errors})
        # Keys the caller sent, with their validated values: a PATCH changes only those.
        return {key: serializer.validated_data[key] for key in serializer.validated_data}


class InboundChannelListMixin(_ChannelMixin):
    def get(self, request, slug, project_id):
        self.access.require_admin()
        ai = llm_configured()
        rows = InboundChannel.objects.filter(project=self.access.project).order_by("created_at")
        return Response([channel_payload(row, ai_available=ai) for row in rows])

    def post(self, request, slug, project_id):
        """Add a channel. A webhook channel's token is in this answer only."""
        self.access.require_channel_writer()
        data = self.validated(partial=False)
        channel, token = channels.create(self.access.project, data)
        body = channel_payload(channel, ai_available=llm_configured())
        if token:
            body["token"] = token
        return Response(body, status=status.HTTP_201_CREATED)


class InboundChannelDetailMixin(_ChannelMixin):
    def get(self, request, slug, project_id, channel_id):
        self.access.require_admin()
        return Response(channel_payload(self.channel(), ai_available=llm_configured()))

    def patch(self, request, slug, project_id, channel_id):
        """Change only the fields sent. A secret sent as "" is cleared; one not sent is kept."""
        self.access.require_channel_writer()
        channel = channels.update(self.channel(), self.validated(partial=True))
        return Response(channel_payload(channel, ai_available=llm_configured()))

    def delete(self, request, slug, project_id, channel_id):
        self.access.require_channel_writer()
        channels.remove(self.channel())
        return Response(status=status.HTTP_204_NO_CONTENT)


class InboundChannelRotateMixin(_ChannelMixin):
    def post(self, request, slug, project_id, channel_id):
        """A new webhook token (in this answer only) or a new public form address."""
        self.access.require_channel_writer()
        channel, extra = channels.rotate(self.channel())
        return Response({**channel_payload(channel), **extra})


class InboundChannelTestMixin(_ChannelMixin):
    def post(self, request, slug, project_id, channel_id):
        """Connect to the mailbox, log in and open the folder; nothing is read or changed."""
        self.access.require_channel_writer()
        channel = self.channel()
        if channel.kind != ChannelKind.IMAP:
            raise BadRequest("Only an IMAP channel can be tested.", code="NOT_IMAP")
        try:
            return Response(imap.check_connection(channel))
        except Exception as exc:  # the admin sees why; nothing else happens
            return Response({"ok": False, "error": imap.describe_error(exc)})


class InboundChannelPollMixin(_ChannelMixin):
    def post(self, request, slug, project_id, channel_id):
        """Read the mailbox now instead of at its next slot."""
        self.access.require_admin()
        channel = self.channel()
        if channel.kind != ChannelKind.IMAP or not channel.is_enabled:
            raise BadRequest("Only an enabled IMAP channel can be polled.", code="NOT_POLLABLE")
        from plane.inbound.tasks import poll_inbound_channel

        InboundChannel.objects.filter(pk=channel.pk).update(next_poll_at=timezone.now())
        poll_inbound_channel.delay(str(channel.id))
        return Response({"queued": True}, status=status.HTTP_202_ACCEPTED)


class InboundChannelMessagesMixin(_ChannelMixin):
    def get(self, request, slug, project_id, channel_id):
        """What reached the channel lately, newest first; `?before=<created_at>` for the next page."""
        self.access.require_admin()
        rows = InboundMessage.objects.filter(channel=self.channel()).order_by("-created_at")
        before = request.query_params.get("before")
        if before:
            from django.utils.dateparse import parse_datetime

            moment = parse_datetime(before)
            if moment is None:
                raise BadRequest("before must be a date-time.")
            rows = rows.filter(created_at__lt=moment)
        page = list(rows[: MESSAGES_PAGE + 1])
        return Response(
            {
                "results": [message_payload(row) for row in page[:MESSAGES_PAGE]],
                "next_before": page[MESSAGES_PAGE - 1].created_at if len(page) > MESSAGES_PAGE else None,
            }
        )
