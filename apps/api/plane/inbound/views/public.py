# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""The endpoints outsiders call: the inbound-email webhook (a channel token) and public web forms (no auth)."""

import base64
import binascii
import json

from django.http import QueryDict
from django.utils import timezone
from rest_framework import status
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from rest_framework.throttling import SimpleRateThrottle
from rest_framework.views import APIView

from plane.inbound import forms, webhook
from plane.inbound.exceptions import BadRequest, Conflict, InboundError, TooLarge, Unauthorized
from plane.inbound.models import ChannelKind, ChannelStatus, InboundChannel, WebhookFormat
from plane.inbound.processing import process_message, process_raw
from plane.inbound.secrets import decrypt, token_matches

# Room for base64 and the JSON or form envelope around a message of the channel's maximum size.
ENVELOPE_FACTOR = 1.4
ENVELOPE_SLACK = 64 * 1024


class _IPThrottle(SimpleRateThrottle):
    def get_cache_key(self, request, view):
        return f"{self.scope}:{self.get_ident(request)}"


class _WebhookThrottle(_IPThrottle):
    scope = "inbound_email_webhook"
    rate = "300/minute"


class _FormReadThrottle(_IPThrottle):
    scope = "inbound_form_read"
    rate = "60/minute"


class _FormSubmitThrottle(_IPThrottle):
    scope = "inbound_form_submit"
    rate = "20/minute"


class _PublicEndpoint(APIView):
    # No session or personal token: the webhook checks its channel token, forms are public.
    authentication_classes: list = []
    permission_classes = [AllowAny]

    def handle_exception(self, exc):
        if isinstance(exc, InboundError):
            return Response(exc.body(), status=exc.http_status)
        return super().handle_exception(exc)


def _authorization_token(request) -> str:
    """The token from `Authorization: Bearer <token>`, or the password of HTTP basic auth (`https://any:<token>@host/...`,
    the form Postmark and Mailgun accept), which keeps the token out of the access logs that record the path."""
    scheme, _, value = request.headers.get("Authorization", "").partition(" ")
    scheme, value = scheme.lower(), value.strip()
    if scheme == "bearer":
        return value
    if scheme == "basic":
        try:
            decoded = base64.b64decode(value, validate=True).decode("utf-8")
        except (binascii.Error, ValueError):
            return ""
        return decoded.partition(":")[2]
    return ""


def _health(channel: InboundChannel, ok: bool, error: str = "") -> None:
    if ok:
        InboundChannel.objects.filter(pk=channel.pk).update(
            status=ChannelStatus.OK, last_success_at=timezone.now(), consecutive_failures=0, last_error=""
        )
    else:
        InboundChannel.objects.filter(pk=channel.pk).update(
            status=ChannelStatus.ERROR, last_error=error[:500], last_error_at=timezone.now()
        )


class InboundEmailWebhookEndpoint(_PublicEndpoint):
    throttle_classes = [_WebhookThrottle]
    parser_classes = [JSONParser, MultiPartParser, FormParser]

    def post(self, request, channel_id, token=None):
        """One inbound email. The token is the last path segment, an `X-Inbound-Token` header, a bearer token or the
        basic-auth password."""
        token = token or request.headers.get("X-Inbound-Token") or _authorization_token(request)
        channel = (
            InboundChannel.objects.select_related("project", "project__workspace")
            .filter(pk=channel_id, kind=ChannelKind.WEBHOOK)
            .first()
        )
        # One answer for an unknown channel and a wrong token: the endpoint does not tell which channels exist.
        if channel is None or not token_matches(token, channel.webhook_token_hash):
            raise Unauthorized("Unknown channel or wrong token.", code="BAD_TOKEN")
        if not channel.is_enabled:
            raise Conflict("This channel is turned off.", code="CHANNEL_DISABLED")
        project = channel.project
        if project.archived_at is not None or not project.intake_view:
            raise Conflict("Intake is turned off for this project.", code="INTAKE_DISABLED")
        try:
            length = int(request.META.get("CONTENT_LENGTH") or 0)
        except ValueError:
            length = 0
        if length > channel.max_message_bytes * ENVELOPE_FACTOR + ENVELOPE_SLACK:
            raise TooLarge("The message is larger than this channel accepts.", code="TOO_LARGE")
        if channel.webhook_format == WebhookFormat.MAILGUN:
            fields = request.data
            if channel.has_signing_key:
                webhook.verify_mailgun(fields, decrypt(channel.mailgun_signing_key_encrypted))
            parsed, size = webhook.from_mailgun(fields, request.FILES)
        elif channel.webhook_format == WebhookFormat.POSTMARK:
            parsed, size = webhook.from_postmark(self._json(request))
        else:
            parsed, size = webhook.from_generic(self._json(request))
        if isinstance(parsed, bytes):
            outcome = process_raw(channel, parsed)
        else:
            outcome = process_message(channel, parsed, size=size)
        message = outcome.message
        if not outcome.handled:
            _health(channel, False, message.detail if message else "The message could not be handled.")
            return Response(
                {"error": "The message could not be handled; send it again later.", "code": "FAILED"},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )
        _health(channel, True)
        return Response(
            {
                "result": outcome.result,
                "duplicate": outcome.duplicate,
                "work_item_id": str(message.issue_id) if message and message.issue_id else None,
            }
        )

    @staticmethod
    def _json(request):
        data = request.data
        if isinstance(data, QueryDict):
            # A form post to a JSON channel: Postmark and the generic shape are JSON only.
            raise BadRequest("Send the payload as JSON.", code="NOT_JSON")
        if isinstance(data, (str, bytes)):
            try:
                data = json.loads(data)
            except ValueError:
                raise BadRequest("Send the payload as JSON.", code="NOT_JSON") from None
        return data


class PublicFormEndpoint(_PublicEndpoint):
    throttle_classes = [_FormReadThrottle]

    def get(self, request, anchor):
        """What the public page shows: no project, workspace or property is named."""
        return Response(forms.public_payload(forms.public_form(anchor)))


class PublicFormSubmitEndpoint(_PublicEndpoint):
    throttle_classes = [_FormSubmitThrottle]
    parser_classes = [JSONParser]

    def post(self, request, anchor):
        try:
            length = int(request.META.get("CONTENT_LENGTH") or 0)
        except ValueError:
            length = 0
        if length > forms.MAX_SUBMISSION_BYTES:
            raise TooLarge("The submission is too large.", code="TOO_LARGE")
        channel = forms.public_form(anchor)
        ip = _FormSubmitThrottle().get_ident(request)
        return Response(forms.submit(channel, request.data, ip))
