"""Workspace dashboard: widgets aggregated server-side (throughput, cycle time, aging, time, customers, coding), and
the caller's own layout."""

from __future__ import annotations

from typing import Any, Literal

from fastmcp import FastMCP
from plane.api.base_resource import BaseResource
from plane.errors.errors import HttpError

from plane_mcp.client import get_plane_client_context
from plane_mcp.toolkit import Action, IdList, build_annotations, build_description, coerce_list, needs
from plane_mcp.tools.coding_job import _refusal

NAME = "dashboard"
TITLE = "Dashboard"

_PARAMS = ("range", "date_from", "date_to", "project_ids", "group_by", "limit", "refresh")

ACTIONS = (
    Action("widgets", read=True, note="the widgets and their params"),
    Action("data", ("widget",), _PARAMS, read=True, note="one widget's chart-ready series"),
    Action("layout", read=True, note="your layout, or the default"),
    Action("save_layout", ("widgets",), note="replaces yours; [{id, widget, size S|M|L, params}]"),
    Action("reset_layout", destructive=True, note="back to the default"),
)

# Kept short: the whole listing has a size budget (tests/tools/test_conformance.py).
FOOTER = (
    "Counts only projects you are a member of (workspace admins too); a restricted guest's own items; time: "
    "everyone's on items you see. range: 4w|12w|26w|52w, or date_from/date_to (YYYY-MM-DD, workspace tz). Cached 60 s."
)

LEGACY: dict[str, str] = {}


class Dashboard(BaseResource):
    """The dashboard endpoints, which plane-sdk does not cover."""

    def __init__(self, config: Any) -> None:
        super().__init__(config, "/workspaces/")

    def widgets(self, workspace_slug: str) -> Any:
        return self._get(f"{workspace_slug}/dashboard/widgets")

    def data(self, workspace_slug: str, widget: str, params: dict[str, Any]) -> Any:
        return self._get(f"{workspace_slug}/dashboard/widgets/{widget}", params=params)

    def layout(self, workspace_slug: str) -> Any:
        return self._get(f"{workspace_slug}/dashboard/layout")

    def save_layout(self, workspace_slug: str, widgets: list[Any]) -> Any:
        return self._put(f"{workspace_slug}/dashboard/layout", {"widgets": widgets})

    def reset_layout(self, workspace_slug: str) -> None:
        self._delete(f"{workspace_slug}/dashboard/layout")


def dashboard_api(client: Any) -> Dashboard:
    return Dashboard(client.config)


def register(mcp: FastMCP) -> None:
    @mcp.tool(
        name=NAME,
        description=build_description("Workspace dashboard widgets and your layout.", ACTIONS, FOOTER),
        annotations=build_annotations(TITLE, ACTIONS),
    )
    def dashboard(
        action: Literal["widgets", "data", "layout", "save_layout", "reset_layout"],
        widget: str = "",
        range: str = "",
        date_from: str = "",
        date_to: str = "",
        project_ids: IdList = "",
        group_by: str = "",
        limit: int = 0,
        refresh: bool = False,
        widgets: list[dict[str, Any]] | str = "",
    ) -> dict[str, Any] | str | None:
        if action == "data" and (error := needs(action, widget=widget.strip())):
            return error
        layout = coerce_list(widgets, split=False) if action == "save_layout" else None
        if action == "save_layout" and layout is None:
            return "Error: action 'save_layout' requires: widgets (a list; [] for an empty dashboard)."
        client, workspace_slug = get_plane_client_context()
        api = dashboard_api(client)
        try:
            if action == "widgets":
                return api.widgets(workspace_slug)
            if action == "layout":
                return api.layout(workspace_slug)
            if action == "save_layout":
                return api.save_layout(workspace_slug, layout)
            if action == "reset_layout":
                api.reset_layout(workspace_slug)
                return api.layout(workspace_slug)
            params: dict[str, Any] = {
                name: value
                for name, value in (
                    ("range", range),
                    ("date_from", date_from),
                    ("date_to", date_to),
                    ("group_by", group_by),
                )
                if value
            }
            ids = coerce_list(project_ids)
            if ids:
                params["project_ids"] = ",".join(ids)
            if limit:
                params["limit"] = limit
            if refresh:
                params["refresh"] = "true"
            return api.data(workspace_slug, widget.strip(), params)
        except HttpError as exc:
            if refusal := _refusal(exc):
                return refusal
            raise
