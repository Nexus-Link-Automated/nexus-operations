"""Nexus Messages: channels, DMs, threads and messages, through the public API's chat routes."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any, Literal

from fastmcp import FastMCP
from plane.api.base_resource import BaseResource
from plane.errors.errors import HttpError

from plane_mcp.client import get_plane_client_context
from plane_mcp.toolkit import MENTION_TOKEN, Action, build_annotations, build_description, needs, one_of
from plane_mcp.toolkit.mentions import render_mentions, tokenize_mentions

NAME = "message"
TITLE = "Messages"

KINDS = ("public", "private")
ROLES = ("admin", "member")

ACTIONS = (
    Action("me", read=True),
    Action("list_channels", (), ("member", "archived"), read=True, note="member false: joinable"),
    Action("get_channel", ("channel_id",), read=True),
    Action("create_channel", ("name",), ("kind", "description", "project_id")),
    Action("update_channel", ("channel_id",), ("name", "description", "project_id"), note='project_id "none" unlinks'),
    Action("archive_channel", ("channel_id",)),
    Action("unarchive_channel", ("channel_id",)),
    Action("join", ("channel_id",)),
    Action("leave", ("channel_id",)),
    Action("list_members", ("channel_id",), read=True),
    Action("add_members", ("channel_id", "user_ids")),
    Action("set_role", ("channel_id", "user_id", "role")),
    Action("remove_member", ("channel_id", "user_id"), destructive=True),
    Action("open_dm", ("user_ids",), note="gets or creates"),
    Action("list", ("channel_id",), ("thread_id", "before", "after", "limit"), read=True),
    Action("get", ("channel_id", "message_id"), read=True),
    Action("send", ("channel_id", "body_html"), ("thread_id",)),
    Action("edit", ("channel_id", "message_id", "body_html")),
    Action("delete", ("channel_id", "message_id"), destructive=True),
    Action("mark_read", ("channel_id", "message_id")),
    Action("search", ("query",), ("channel_id", "sender_id", "since", "until", "before", "limit"), read=True),
)

# Kept short: the whole listing has a size budget (tests/tools/test_conformance.py).
FOOTER = (
    f"body_html: HTML, e.g. '<p>Done.</p>'; mention with {MENTION_TOKEN}. thread_id: a top-level message. "
    "Pages oldest first; before/after: message ids. Edit own only. since/until: ISO 8601."
)

LEGACY: dict[str, str] = {}


class Chat(BaseResource):
    """The chat routes, which plane-sdk does not cover: same base URL, session and auth as its resources."""

    def __init__(self, config: Any) -> None:
        super().__init__(config, "/workspaces/")

    def get(self, workspace_slug: str, path: str, params: Mapping[str, Any] | None = None) -> Any:
        return self._get(f"{workspace_slug}/chat/{path}", params=params)

    def post(self, workspace_slug: str, path: str, data: Mapping[str, Any] | None = None) -> Any:
        return self._post(f"{workspace_slug}/chat/{path}", data)

    def patch(self, workspace_slug: str, path: str, data: Mapping[str, Any]) -> Any:
        return self._patch(f"{workspace_slug}/chat/{path}", data)

    def delete(self, workspace_slug: str, path: str) -> None:
        self._delete(f"{workspace_slug}/chat/{path}")


def chat(client: Any) -> Chat:
    return Chat(client.config)


def _readable(payload: Any) -> Any:
    """Mention elements in message bodies as `@[uuid]` tokens, as the tool takes them."""
    if isinstance(payload, list):
        return [_readable(item) for item in payload]
    if isinstance(payload, dict):
        if "results" in payload:
            return {**payload, "results": _readable(payload["results"])}
        if isinstance(payload.get("message"), dict):
            return {**payload, "message": _readable(payload["message"])}
        if isinstance(payload.get("body_html"), str):
            return {**payload, "body_html": tokenize_mentions(payload["body_html"])}
    return payload


def _refusal(exc: HttpError) -> str | None:
    """The API's reason for a refusal the caller can act on: its `error` (and `code`), or the fields it refused."""
    body = exc.response
    if exc.status_code not in (400, 403, 404, 409, 429) or not isinstance(body, dict) or not body:
        return None
    if "error" not in body:
        return f"Error: {body}"
    message = f"Error: {body['error']}"
    if body.get("code"):
        message += f" ({body['code']})"
    if body.get("retry_after") is not None:
        message += f" Retry after {body['retry_after']}s."
    return message


def _project(value: str) -> str | None:
    return None if value.lower() == "none" else value


def register(mcp: FastMCP) -> None:
    @mcp.tool(
        name=NAME,
        description=build_description("Nexus Messages: channels, DMs, threads and messages.", ACTIONS, FOOTER),
        annotations=build_annotations(TITLE, ACTIONS),
    )
    def message(
        action: Literal[
            "me",
            "list_channels",
            "get_channel",
            "create_channel",
            "update_channel",
            "archive_channel",
            "unarchive_channel",
            "join",
            "leave",
            "list_members",
            "add_members",
            "set_role",
            "remove_member",
            "open_dm",
            "list",
            "get",
            "send",
            "edit",
            "delete",
            "mark_read",
            "search",
        ],
        channel_id: str = "",
        message_id: str = "",
        thread_id: str = "",
        name: str = "",
        kind: str = "",
        description: str | None = None,
        project_id: str = "",
        # Tri-state: False lists the channels to join, unset lists every one.
        member: bool | None = None,
        archived: bool = False,
        user_id: str = "",
        role: str = "",
        user_ids: list[str] | None = None,
        body_html: str = "",
        query: str = "",
        sender_id: str = "",
        since: str = "",
        until: str = "",
        before: str = "",
        after: str = "",
        limit: int = 0,
    ) -> dict[str, Any] | list[dict[str, Any]] | str | None:
        if error := one_of("kind", kind, KINDS) or one_of("role", role, ROLES):
            return error
        client, workspace_slug = get_plane_client_context()
        api = chat(client)

        def get(path: str, params: dict[str, Any] | None = None) -> Any:
            return _readable(api.get(workspace_slug, path, params))

        try:
            if action == "me":
                return get("me")
            if action == "list_channels":
                params: dict[str, Any] = {"archived": "true"} if archived else {}
                if member is not None:
                    params["member"] = "true" if member else "false"
                return get("channels", params)
            if action == "create_channel":
                if error := needs(action, name=name):
                    return error
                data: dict[str, Any] = {"name": name, "kind": kind or "public"}
                if description is not None:
                    data["description"] = description
                if project_id:
                    data["project"] = _project(project_id)
                return api.post(workspace_slug, "channels", data)
            if action == "open_dm":
                if error := needs(action, user_ids=user_ids):
                    return error
                return api.post(workspace_slug, "dms", {"member_ids": user_ids})
            if action == "search":
                if error := needs(action, query=query):
                    return error
                filters = {"channel": channel_id, "sender": sender_id, "since": since, "until": until}
                params = {"q": query, **{key: value for key, value in filters.items() if value}}
                if before:
                    params["before"] = before
                if limit:
                    params["limit"] = limit
                return get("search", params)

            if error := needs(action, channel_id=channel_id):
                return error
            channel = f"channels/{channel_id}"
            if action == "get_channel":
                return get(channel)
            if action == "update_channel":
                data = {"name": name} if name else {}
                if description is not None:
                    data["description"] = description
                if project_id:
                    data["project"] = _project(project_id)
                if not data:
                    return "Error: action 'update_channel' needs name, description or project_id."
                return api.patch(workspace_slug, channel, data)
            if action == "archive_channel":
                return api.post(workspace_slug, f"{channel}/archive")
            if action == "unarchive_channel":
                api.delete(workspace_slug, f"{channel}/archive")
                return get(channel)
            if action in ("join", "leave"):
                result = api.post(workspace_slug, f"{channel}/{action}")
                return result if action == "join" else {"left": True, "channel_id": channel_id}
            if action == "list_members":
                return get(f"{channel}/members")
            if action == "add_members":
                if error := needs(action, user_ids=user_ids):
                    return error
                return api.post(workspace_slug, f"{channel}/members", {"member_ids": user_ids})
            if action == "set_role":
                if error := needs(action, user_id=user_id, role=role):
                    return error
                return api.patch(workspace_slug, f"{channel}/members/{user_id}", {"role": role})
            if action == "remove_member":
                if error := needs(action, user_id=user_id):
                    return error
                api.delete(workspace_slug, f"{channel}/members/{user_id}")
                return {"removed": True, "user_id": user_id}
            if action == "list":
                page = {key: value for key, value in (("before", before), ("after", after)) if value}
                if limit:
                    page["limit"] = limit
                path = f"{channel}/messages/{thread_id}/replies" if thread_id else f"{channel}/messages"
                return get(path, page)
            if action == "send":
                if error := needs(action, body_html=body_html):
                    return error
                data = {"body_html": render_mentions(body_html)}
                if thread_id:
                    data["parent_id"] = thread_id
                return _readable(api.post(workspace_slug, f"{channel}/messages", data))

            if error := needs(action, message_id=message_id):
                return error
            if action == "get":
                return get(f"{channel}/messages/{message_id}")
            if action == "edit":
                if error := needs(action, body_html=body_html):
                    return error
                data = {"body_html": render_mentions(body_html)}
                return _readable(api.patch(workspace_slug, f"{channel}/messages/{message_id}", data))
            if action == "delete":
                api.delete(workspace_slug, f"{channel}/messages/{message_id}")
                return {"deleted": True, "message_id": message_id}
            return api.post(workspace_slug, f"{channel}/read", {"message_id": message_id})
        except HttpError as exc:
            if refusal := _refusal(exc):
                return refusal
            raise
