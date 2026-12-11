# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""The call_webhook action: POST the run to an outside URL, signed with HMAC-SHA256.

The body is JSON (below). `X-Nexus-Signature: sha256=<hex>` is the HMAC-SHA256 of the exact body bytes with the
action's secret; `X-Nexus-Delivery` is `<run id>:<action index>`, the same on a retry, so a receiver can ignore
duplicates.

    {"event": "automation.run", "rule": {"id", "name"}, "run_id", "trigger": {"kind", "changes", "actor_id"},
     "work_item": {"id", "key", "name", "state", "state_group", "priority", "url"} | null, "sent_at"}

The URL is checked like Plane's own webhooks (`plane.utils.ip_address.validate_url` with `WEBHOOK_ALLOWED_IPS` /
`WEBHOOK_ALLOWED_HOSTS`, and `WEBHOOK_DISALLOWED_DOMAINS`) when the rule is saved, and the request goes through the
SSRF-safe client (`plane.utils.url_security.pinned_fetch`): the address checked is the one connected to, and
redirects are not followed. A private or internal address is refused both times.

The secret is write-only: the API never shows it. Saving a rule without it keeps the secret of the webhook action
that had the same URL. Agent sessions cannot add or change a webhook action (`sensitive`): an in-app agent works from
text anyone in the workspace can write.
"""

import hashlib
import hmac
import json
import time
from urllib.parse import urlparse

import requests
from django.conf import settings
from django.core.serializers.json import DjangoJSONEncoder
from django.utils import timezone

from plane.automation.exceptions import ActionFailed
from plane.automation.registry import ActionType, ConfigError, register_action

TIMEOUT_SECONDS = 10
MAX_RESPONSE_LOG = 500
# What is read of the receiver's answer: enough for the log. The rest is never downloaded.
MAX_RESPONSE_READ = 4096
SECRET_MIN = 16
SECRET_MAX = 255


def check_url(url: str) -> None:
    """Raise ConfigError if `url` is not one an automation may call."""
    from plane.utils.ip_address import validate_url

    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise ConfigError({"url": "Give an http or https URL."})
    hostname = parsed.hostname.rstrip(".").lower()
    allowed_hosts = getattr(settings, "WEBHOOK_ALLOWED_HOSTS", []) or []
    if hostname not in allowed_hosts:
        disallowed = list(getattr(settings, "WEBHOOK_DISALLOWED_DOMAINS", []) or [])
        if any(hostname == domain or hostname.endswith("." + domain) for domain in disallowed):
            raise ConfigError({"url": "That domain is not allowed."})
    try:
        validate_url(
            url,
            allowed_ips=getattr(settings, "WEBHOOK_ALLOWED_IPS", None),
            allowed_hosts=allowed_hosts,
        )
    except ValueError:
        raise ConfigError({"url": "That address is private, internal or does not resolve."})


def _read_start(response) -> str:
    """The start of the answer's body, read as it streams in: at most MAX_RESPONSE_READ bytes, and no longer than
    TIMEOUT_SECONDS in all (the timeout given to `requests` is per read, so a receiver trickling bytes could otherwise
    hold the worker until the run's time limit)."""
    deadline = time.monotonic() + TIMEOUT_SECONDS
    data = b""
    try:
        for chunk in response.iter_content(chunk_size=1024):
            data += chunk or b""
            if len(data) >= MAX_RESPONSE_READ or time.monotonic() > deadline:
                break
    except requests.RequestException:
        pass
    return data[:MAX_RESPONSE_READ].decode("utf-8", errors="replace")[:MAX_RESPONSE_LOG]


def sign(secret: str, body: bytes) -> str:
    return "sha256=" + hmac.new(secret.encode(), body, hashlib.sha256).hexdigest()


def _work_item(ctx) -> dict | None:
    issue = ctx.issue
    if issue is None:
        return None
    variables = ctx.variables()
    return {
        "id": str(issue.id),
        "key": variables.get("work_item.key"),
        "name": issue.name,
        "state": issue.state.name if issue.state_id else None,
        "state_group": issue.state.group if issue.state_id else None,
        "priority": issue.priority,
        "project_id": str(issue.project_id),
        "url": variables.get("work_item.url") or None,
    }


@register_action
class CallWebhook(ActionType):
    key = "call_webhook"
    label = "Call a webhook"
    description = (
        "POST the run as JSON to a public http(s) URL, signed with HMAC-SHA256 of the body in X-Nexus-Signature. "
        "Private and internal addresses are refused. The secret is write-only (16+ characters); leave it out on "
        "update to keep the one already set for that URL."
    )
    sensitive = True
    schema = {
        "type": "object",
        "properties": {
            "url": {"type": "string", "minLength": 8, "maxLength": 2000},
            "secret": {"type": "string", "minLength": SECRET_MIN, "maxLength": SECRET_MAX},
            "include_work_item": {"type": "boolean"},
        },
        "required": ["url"],
        "additionalProperties": False,
    }

    def clean(self, config, scope):
        if not scope.runtime:
            check_url(config["url"])
        if "secret" not in config:
            previous = next(
                (
                    (action.get("config") or {}).get("secret")
                    for action in scope.previous_actions or []
                    if isinstance(action, dict)
                    and action.get("type") == self.key
                    and (action.get("config") or {}).get("url") == config["url"]
                ),
                None,
            )
            if not previous:
                if scope.runtime:
                    raise ConfigError({"secret": "The webhook has no secret."})
                raise ConfigError({"secret": f"Set a secret of at least {SECRET_MIN} characters to sign requests."})
            config["secret"] = previous
        config.setdefault("include_work_item", True)
        return config

    def public_config(self, config):
        shown = {key: value for key, value in config.items() if key != "secret"}
        shown["has_secret"] = bool(config.get("secret"))
        return shown

    def payload(self, ctx, config) -> dict:
        event = ctx.event or {}
        return {
            "event": "automation.run",
            "rule": {"id": str(ctx.rule.id), "name": ctx.rule.name},
            "run_id": str(ctx.run.id) if ctx.run else None,
            "trigger": {
                "kind": event.get("kind"),
                "changes": event.get("changes") or [],
                "actor_id": event.get("actor_id"),
            },
            "work_item": _work_item(ctx) if config.get("include_work_item", True) else None,
            "sent_at": timezone.now().isoformat(),
        }

    def run(self, ctx, config):
        from plane.automation.engine import RetryableActionError
        from plane.utils.url_security import pinned_fetch

        body = json.dumps(self.payload(ctx, config), cls=DjangoJSONEncoder).encode()
        delivery = f"{ctx.run.id if ctx.run else 'dry-run'}:{ctx.action_index}"
        headers = {
            "Content-Type": "application/json",
            "User-Agent": "Nexus-Automation",
            "X-Nexus-Event": "automation.run",
            "X-Nexus-Delivery": delivery,
            "X-Nexus-Signature": sign(config["secret"], body),
        }
        try:
            response = pinned_fetch(
                "POST",
                config["url"],
                allowed_ips=getattr(settings, "WEBHOOK_ALLOWED_IPS", None),
                allowed_hosts=getattr(settings, "WEBHOOK_ALLOWED_HOSTS", None),
                headers=headers,
                data=body,
                timeout=TIMEOUT_SECONDS,
                stream=True,
            )
        except ValueError:
            raise ActionFailed("The webhook address is private, internal or does not resolve.")
        except requests.Timeout:
            raise RetryableActionError(f"The webhook did not answer within {TIMEOUT_SECONDS} seconds.")
        except requests.RequestException:
            raise RetryableActionError("Could not connect to the webhook.")
        try:
            text = _read_start(response)
        finally:
            response.close()
        detail = {"status_code": response.status_code, "delivery": delivery, "response": text}
        if response.status_code >= 500 or response.status_code == 429:
            raise RetryableActionError(f"The webhook answered HTTP {response.status_code}.")
        if not 200 <= response.status_code < 300:
            raise ActionFailed(f"The webhook answered HTTP {response.status_code}.")
        return detail

    def plan(self, ctx, config):
        host = urlparse(config["url"]).hostname
        return f"POST the run to {host} (signed)."
