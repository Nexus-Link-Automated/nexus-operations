# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""The GitHub App's webhook: checking that a delivery is GitHub's and taking it in, fast.

`POST /api/v1/github/webhook/` takes no personal token or cookie: the only proof is the delivery's
`X-Hub-Signature-256`, an HMAC-SHA256 of the exact body with the App's webhook secret (`GITHUB_APP_WEBHOOK_SECRET`).
Without that setting every delivery is refused. A signed delivery is recorded under its `X-GitHub-Delivery` id
(unique, so a delivery sent twice is taken once; one whose handling failed may be redelivered) and handled in a
Celery task (`process_github_delivery`), so GitHub gets its answer (202) at once.
"""

import hashlib
import hmac
import json
import re

from django.conf import settings
from django.db import IntegrityError, transaction

from plane.coding.models import DeliveryStatus, GitHubDelivery

__all__ = [
    "HANDLED_EVENTS",
    "max_body_bytes",
    "Taken",
    "WebhookRefused",
    "secret",
    "sign",
    "take_delivery",
    "verify_signature",
]

# The events the CRM acts on; any other is recorded as ignored (its payload is not kept).
HANDLED_EVENTS = {"pull_request", "check_suite", "check_run", "pull_request_review", "issues"}
_DELIVERY_ID = re.compile(r"^[A-Za-z0-9-]{1,64}$")
_EVENT = re.compile(r"^[a-z_]{1,64}$")
# GitHub caps payloads at 25 MB, but the events the CRM acts on are far smaller (issue and check texts are at most
# 65,536 characters each). Unsigned bodies are read before the signature can be checked, so they are capped first.
DEFAULT_MAX_BODY_BYTES = 5 * 1024 * 1024


class WebhookRefused(Exception):
    def __init__(self, message: str, code: str, status: int):
        super().__init__(message)
        self.message = message
        self.code = code
        self.status = status


def secret() -> str:
    return (getattr(settings, "GITHUB_APP_WEBHOOK_SECRET", "") or "").strip()


def max_body_bytes() -> int:
    try:
        return max(1024, int(getattr(settings, "GITHUB_WEBHOOK_MAX_BODY_BYTES", DEFAULT_MAX_BODY_BYTES)))
    except (TypeError, ValueError):
        return DEFAULT_MAX_BODY_BYTES


def require_secret() -> str:
    key = secret()
    if not key:
        raise WebhookRefused(
            "The GitHub webhook is not set up on this CRM (no webhook secret).", "WEBHOOK_NOT_CONFIGURED", 503
        )
    return key


def sign(body: bytes, key: str) -> str:
    return "sha256=" + hmac.new(key.encode(), body, hashlib.sha256).hexdigest()


def verify_signature(body: bytes, header: str) -> None:
    """Raise `WebhookRefused` unless `header` is the body's signature with the App's webhook secret."""
    key = require_secret()
    if not header or not header.startswith("sha256="):
        raise WebhookRefused("The delivery is not signed.", "SIGNATURE_MISSING", 401)
    # Bytes, so a header with non-ASCII characters is a mismatch, not an error (`compare_digest` refuses such str).
    expected = sign(body, key).encode()
    if not hmac.compare_digest(expected, header.strip().encode("utf-8", "surrogateescape")):
        raise WebhookRefused("The delivery's signature does not match.", "SIGNATURE_INVALID", 401)


class Taken:
    def __init__(self, delivery: GitHubDelivery, queued: bool, duplicate: bool):
        self.delivery = delivery
        self.queued = queued
        self.duplicate = duplicate


def _payload(body: bytes, content_type: str) -> dict:
    text = body.decode("utf-8")
    if content_type.startswith("application/x-www-form-urlencoded"):
        # A webhook set to the form content type sends the JSON in a `payload` field.
        from urllib.parse import parse_qs

        text = (parse_qs(text).get("payload") or [""])[0]
    data = json.loads(text)
    if not isinstance(data, dict):
        raise ValueError("not an object")
    return data


def _repo(payload: dict) -> str:
    repository = payload.get("repository")
    name = repository.get("full_name") if isinstance(repository, dict) else None
    return name.lower()[:255] if isinstance(name, str) else ""


def take_delivery(body: bytes, headers, content_type: str = "application/json") -> Taken:
    """Record a signed delivery and, when it is one the CRM acts on, queue its handling (after commit)."""
    delivery_id = (headers.get("X-GitHub-Delivery") or "").strip()
    event = (headers.get("X-GitHub-Event") or "").strip()
    if not _DELIVERY_ID.match(delivery_id):
        raise WebhookRefused("The delivery has no valid X-GitHub-Delivery id.", "DELIVERY_ID_MISSING", 400)
    if not _EVENT.match(event):
        raise WebhookRefused("The delivery has no valid X-GitHub-Event.", "EVENT_MISSING", 400)
    try:
        payload = _payload(body, content_type or "")
    except (ValueError, UnicodeDecodeError):
        raise WebhookRefused("The delivery's body is not a JSON object.", "PAYLOAD_INVALID", 400)
    action = payload.get("action") if isinstance(payload.get("action"), str) else ""
    handled = event in HANDLED_EVENTS
    fields = {
        "event": event,
        "action": action[:64],
        "repo": _repo(payload),
        "status": DeliveryStatus.QUEUED if handled else DeliveryStatus.IGNORED,
        "result": "" if handled else ("Ping received." if event == "ping" else f"The CRM does not act on {event}."),
        "payload": payload if handled else {},
    }
    with transaction.atomic():
        existing = GitHubDelivery.objects.select_for_update().filter(delivery_id=delivery_id).first()
        if existing is not None:
            # GitHub's "Redeliver" keeps the id: only a delivery whose handling failed is handled again.
            if existing.status != DeliveryStatus.FAILED or not handled:
                return Taken(existing, queued=False, duplicate=True)
            for name, value in fields.items():
                setattr(existing, name, value)
            existing.processed_at = None
            existing.save()
            delivery = existing
        else:
            try:
                with transaction.atomic():
                    delivery = GitHubDelivery.objects.create(delivery_id=delivery_id, **fields)
            except IntegrityError:
                # The same delivery, arriving twice at once.
                return Taken(GitHubDelivery.objects.get(delivery_id=delivery_id), queued=False, duplicate=True)
        if handled:
            from plane.coding.tasks import process_github_delivery

            delivery_pk = str(delivery.pk)
            transaction.on_commit(lambda: process_github_delivery.delay(delivery_pk))
    return Taken(delivery, queued=handled, duplicate=False)
