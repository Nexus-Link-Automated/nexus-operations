"""The connected workspace: its feature flags, and search across it."""

from __future__ import annotations

from typing import Any, Literal

from fastmcp import FastMCP
from plane.api.base_resource import BaseResource
from plane.errors.errors import HttpError
from plane.models.workspaces import WorkspaceFeature

from plane_mcp.client import current_workspace, get_plane_client_context
from plane_mcp.toolkit import Action, build_annotations, build_description, needs

NAME = "workspace"
TITLE = "Workspace settings"

ACTIONS = (
    Action(
        "retrieve",
        note="the workspace this connection is bound to: slug, id, name and how it connected. "
        "id and name are known only on an OAuth connection and are null otherwise",
        read=True,
    ),
    Action("get_features", note="feature flags for the current workspace", read=True),
    Action(
        "update_features",
        optional=("project_grouping", "initiatives", "teams", "customers", "wiki", "pi"),
        note="only the flags you pass are changed",
    ),
    Action(
        "search",
        ("query",),
        ("types", "project_id", "state_group", "since", "until", "include_archived", "cursor", "limit"),
        note="work items (incl. comments), pages and messages you may see, best first; **marks** matches",
        read=True,
    ),
    Action("ask", ("query",), ("types", "project_id"), note="AI answer to a question, citing [n] sources"),
)

FOOTER = (
    "For a project's feature flags use `project get_features` and `project update_features`. "
    "search/ask: types = workitem,page,message; since/until = ISO date."
)

LEGACY = {
    "get_features": "get_features",
    "update_workspace_features": "update_features",
}


class WorkspaceSearch(BaseResource):
    def __init__(self, config: Any) -> None:
        super().__init__(config, "/workspaces/")

    def search(self, workspace_slug: str, params: dict[str, Any]) -> Any:
        return self._get(f"{workspace_slug}/workspace-search", params)

    def ask(self, workspace_slug: str, data: dict[str, Any]) -> Any:
        return self._post(f"{workspace_slug}/workspace-search/ask", data)


def workspace_search(client: Any) -> WorkspaceSearch:
    return WorkspaceSearch(client.config)


def _read(obj: Any, key: str, default: Any = None) -> Any:
    return obj.get(key, default) if isinstance(obj, dict) else getattr(obj, key, default)


def _types(types: str) -> str:
    """This surface says `workitem`; the API's type is `work_item`."""
    names = [name.strip() for name in types.split(",") if name.strip()]
    return ",".join("work_item" if name in ("workitem", "work_item") else name for name in names)


def _snippet(segments: list[dict[str, Any]] | None) -> str:
    return "".join(f"**{s['text']}**" if s.get("match") else s.get("text", "") for s in segments or [])


def _compact(result: dict[str, Any]) -> dict[str, Any]:
    """One result as an agent needs it: what it is, where it is, why it matched, and its link."""
    kind = result.get("type")
    out: dict[str, Any] = {
        "type": "workitem" if kind == "work_item" else kind,
        "id": result.get("id"),
        "title": result.get("title"),
        "snippet": _snippet(result.get("snippet")),
        "matched_in": result.get("matched_in"),
        "url": result.get("web_url") or result.get("url"),
    }
    if result.get("project"):
        out["project"] = result["project"].get("identifier")
    item = result.get("work_item")
    if item:
        out["identifier"] = item.get("identifier")
        out["state"] = (item.get("state") or {}).get("name")
    message = result.get("message")
    if message:
        out["channel"] = message.get("channel_name")
    return out


def _refused(exc: HttpError) -> str | None:
    body = exc.response
    if exc.status_code not in (400, 403, 404, 409, 429, 502) or not isinstance(body, dict) or "error" not in body:
        return None
    message = f"Error: {body['error']}"
    if body.get("code"):
        message += f" ({body['code']})"
    if body.get("errors"):
        message += f" {body['errors']}"
    return message


def register(mcp: FastMCP) -> None:
    @mcp.tool(
        name=NAME,
        description=build_description("The connected workspace: feature flags, and search.", ACTIONS, FOOTER),
        annotations=build_annotations(TITLE, ACTIONS),
    )
    def workspace(
        action: Literal["retrieve", "get_features", "update_features", "search", "ask"],
        # Tri-state throughout: False disables a feature, unset leaves it alone.
        project_grouping: bool | None = None,
        initiatives: bool | None = None,
        teams: bool | None = None,
        customers: bool | None = None,
        wiki: bool | None = None,
        pi: bool | None = None,
        query: str = "",
        types: str = "",
        project_id: str = "",
        state_group: str = "",
        since: str = "",
        until: str = "",
        include_archived: bool = False,
        cursor: str = "",
        limit: int = 0,
    ) -> WorkspaceFeature | dict[str, Any] | str:
        if action == "retrieve":
            return current_workspace()

        if action in ("search", "ask"):
            if error := needs(action, query=query):
                return error
            client, workspace_slug = get_plane_client_context()
            api = workspace_search(client)
            filters = {"type": _types(types), "project": project_id}
            try:
                if action == "ask":
                    answer = api.ask(workspace_slug, {"question": query, **{k: v for k, v in filters.items() if v}})
                    return {
                        "answer": _read(answer, "answer"),
                        "citations": [
                            {**c, "type": "workitem" if c.get("type") == "work_item" else c.get("type")}
                            for c in _read(answer, "citations") or []
                        ],
                    }
                params: dict[str, Any] = {
                    "q": query,
                    **filters,
                    "state_group": state_group,
                    "since": since,
                    "until": until,
                    "cursor": cursor,
                    "limit": limit,
                }
                params = {k: v for k, v in params.items() if v}
                if include_archived:
                    params["include_archived"] = "true"
                found = api.search(workspace_slug, params)
            except HttpError as exc:
                if refusal := _refused(exc):
                    return refusal
                raise
            return {
                "results": [_compact(result) for result in _read(found, "results") or [] if isinstance(result, dict)],
                "next_cursor": _read(found, "next_cursor"),
                "mode": _read(found, "mode"),
            }

        client, workspace_slug = get_plane_client_context()

        if action == "get_features":
            return client.workspaces.get_features(workspace_slug=workspace_slug)

        flags = {
            "project_grouping": project_grouping,
            "initiatives": initiatives,
            "teams": teams,
            "customers": customers,
            "wiki": wiki,
            "pi": pi,
        }
        data = WorkspaceFeature(**{k: v for k, v in flags.items() if v is not None})
        return client.workspaces.update_features(workspace_slug=workspace_slug, data=data)
