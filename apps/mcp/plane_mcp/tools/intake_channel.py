"""Intake channels (email by IMAP or webhook, public web forms) and the AI triage suggestions on intake items."""

from __future__ import annotations

import json
from typing import Any, Literal

from fastmcp import FastMCP
from plane.api.base_resource import BaseResource
from plane.errors.errors import HttpError

from plane_mcp.client import get_plane_client_context
from plane_mcp.toolkit import Action, build_annotations, build_description, needs
from plane_mcp.tools.coding_job import _refusal

NAME = "intake_channel"
TITLE = "Intake channels"

ACTIONS = (
    Action("list", ("project_id",), read=True),
    Action("get", ("project_id", "channel_id"), read=True),
    Action("create", ("project_id", "kind", "name"), ("config",), note="webhook: returns token once, never store it"),
    Action("update", ("project_id", "channel_id"), ("name", "config")),
    Action("delete", ("project_id", "channel_id"), destructive=True),
    Action("rotate", ("project_id", "channel_id"), note="new webhook token (once) or form address"),
    Action("test", ("project_id", "channel_id"), note="IMAP login check"),
    Action("poll", ("project_id", "channel_id"), note="read the mailbox now"),
    Action("messages", ("project_id", "channel_id"), ("before",), read=True, note="recent mail and its result"),
    Action("suggestions", ("project_id", "workitem_id"), read=True, note="AI triage suggestions"),
    Action("suggest", ("project_id", "workitem_id"), note="ask the AI again; hourly budget per project"),
    Action("apply_suggestion", ("project_id", "workitem_id", "suggestion_id"), note="duplicate: admins only"),
    Action("dismiss_suggestion", ("project_id", "workitem_id", "suggestion_id")),
)

# Kept short: the whole listing has a size budget (tests/tools/test_conformance.py).
FOOTER = (
    "Channels: project admins. kind: imap, webhook, form. config: JSON object of fields, e.g. imap_host, imap_port, "
    "imap_username, imap_password, imap_folder, webhook_format (generic|postmark|mailgun), mailgun_signing_key, "
    "form_fields, ai_triage, auto_apply_suggestions. Secrets are write-only: never returned, only has_password/"
    "has_signing_key; leave one out to keep it. workitem_id: the intake item's work item."
)

LEGACY: dict[str, str] = {}


class IntakeChannels(BaseResource):
    """The inbound endpoints, which plane-sdk does not cover. The webhook and the public forms are for outsiders and
    are deliberately absent."""

    def __init__(self, config: Any) -> None:
        super().__init__(config, "/workspaces/")

    def _channels(self, workspace_slug: str, project_id: str) -> str:
        return f"{workspace_slug}/projects/{project_id}/inbound-channels"

    def _suggestions(self, workspace_slug: str, project_id: str, workitem_id: str) -> str:
        return f"{workspace_slug}/projects/{project_id}/intake-issues/{workitem_id}/suggestions"

    def list(self, workspace_slug: str, project_id: str) -> Any:
        return self._get(self._channels(workspace_slug, project_id))

    def retrieve(self, workspace_slug: str, project_id: str, channel_id: str) -> Any:
        return self._get(f"{self._channels(workspace_slug, project_id)}/{channel_id}")

    def create(self, workspace_slug: str, project_id: str, data: dict[str, Any]) -> Any:
        return self._post(self._channels(workspace_slug, project_id), data)

    def update(self, workspace_slug: str, project_id: str, channel_id: str, data: dict[str, Any]) -> Any:
        return self._patch(f"{self._channels(workspace_slug, project_id)}/{channel_id}", data)

    def delete(self, workspace_slug: str, project_id: str, channel_id: str) -> None:
        self._delete(f"{self._channels(workspace_slug, project_id)}/{channel_id}")

    def command(self, workspace_slug: str, project_id: str, channel_id: str, command: str) -> Any:
        return self._post(f"{self._channels(workspace_slug, project_id)}/{channel_id}/{command}")

    def messages(self, workspace_slug: str, project_id: str, channel_id: str, params: dict[str, str]) -> Any:
        return self._get(f"{self._channels(workspace_slug, project_id)}/{channel_id}/messages", params=params)

    def suggestions(self, workspace_slug: str, project_id: str, workitem_id: str) -> Any:
        return self._get(self._suggestions(workspace_slug, project_id, workitem_id))

    def suggest(self, workspace_slug: str, project_id: str, workitem_id: str) -> Any:
        return self._post(self._suggestions(workspace_slug, project_id, workitem_id))

    def decide(self, workspace_slug: str, project_id: str, workitem_id: str, suggestion_id: str, verb: str) -> Any:
        return self._post(f"{self._suggestions(workspace_slug, project_id, workitem_id)}/{suggestion_id}/{verb}")


def intake_channels(client: Any) -> IntakeChannels:
    return IntakeChannels(client.config)


def _answer_refusal(exc: HttpError) -> str | None:
    """The API's reason, also for a 429 (the project's hourly AI triage budget is used up: AI_BUDGET_USED)."""
    body = exc.response
    if exc.status_code == 429 and isinstance(body, dict) and isinstance(body.get("error"), str):
        return f"Error: {body['error']}" + (f" ({body['code']})" if body.get("code") else "")
    return _refusal(exc)


def _config(config: str) -> dict[str, Any] | str:
    if not config.strip():
        return {}
    try:
        data = json.loads(config)
    except ValueError:
        return "Error: config must be a JSON object."
    if not isinstance(data, dict):
        return "Error: config must be a JSON object."
    return data


def register(mcp: FastMCP) -> None:
    @mcp.tool(
        name=NAME,
        description=build_description(
            "Email and web forms into a project's Intake, and AI triage suggestions.", ACTIONS, FOOTER
        ),
        annotations=build_annotations(TITLE, ACTIONS),
    )
    def intake_channel(
        action: Literal[
            "list",
            "get",
            "create",
            "update",
            "delete",
            "rotate",
            "test",
            "poll",
            "messages",
            "suggestions",
            "suggest",
            "apply_suggestion",
            "dismiss_suggestion",
        ],
        project_id: str = "",
        channel_id: str = "",
        kind: str = "",
        name: str = "",
        config: str = "",
        before: str = "",
        workitem_id: str = "",
        suggestion_id: str = "",
    ) -> dict[str, Any] | list[dict[str, Any]] | str | None:
        name = name.strip()
        if action == "list":
            error = needs(action, project_id=project_id)
        elif action == "create":
            error = needs(action, project_id=project_id, kind=kind, name=name)
        elif action in ("suggestions", "suggest"):
            error = needs(action, project_id=project_id, workitem_id=workitem_id)
        elif action in ("apply_suggestion", "dismiss_suggestion"):
            error = needs(action, project_id=project_id, workitem_id=workitem_id, suggestion_id=suggestion_id)
        else:
            error = needs(action, project_id=project_id, channel_id=channel_id)
        if error:
            return error
        data = _config(config)
        if isinstance(data, str):
            return data
        if name:
            data["name"] = name
        client, workspace_slug = get_plane_client_context()
        api = intake_channels(client)
        try:
            if action == "list":
                return api.list(workspace_slug, project_id)
            if action == "get":
                return api.retrieve(workspace_slug, project_id, channel_id)
            if action == "create":
                return api.create(workspace_slug, project_id, {**data, "kind": kind})
            if action == "update":
                if not data:
                    return "Error: action 'update' needs a name or config."
                return api.update(workspace_slug, project_id, channel_id, data)
            if action == "delete":
                api.delete(workspace_slug, project_id, channel_id)
                return None
            if action in ("rotate", "test", "poll"):
                return api.command(workspace_slug, project_id, channel_id, action)
            if action == "messages":
                return api.messages(workspace_slug, project_id, channel_id, {"before": before} if before else {})
            if action == "suggestions":
                return api.suggestions(workspace_slug, project_id, workitem_id)
            if action == "suggest":
                return api.suggest(workspace_slug, project_id, workitem_id)
            verb = "apply" if action == "apply_suggestion" else "dismiss"
            return api.decide(workspace_slug, project_id, workitem_id, suggestion_id, verb)
        except HttpError as exc:
            if refusal := _answer_refusal(exc):
                return refusal
            raise
