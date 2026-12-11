"""Time logged against a work item, and time reports."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any, Literal

from fastmcp import FastMCP
from plane.api.base_resource import BaseResource
from plane.models.work_items import WorkItemWorkLog

from plane_mcp.client import get_plane_client_context
from plane_mcp.toolkit import Action, build_annotations, build_description, missing, needs, plan_gated

NAME = "work_log"
TITLE = "Work logs"

ACTIONS = (
    # No cursor/per_page: the endpoint returns every row and the SDK gives back a plain list.
    Action("list", ("project_id", "workitem_id"), read=True),
    Action("create", ("project_id", "workitem_id", "duration"), ("description", "logged_on")),
    Action("update", ("project_id", "workitem_id", "work_log_id"), ("duration", "description", "logged_on")),
    Action("delete", ("project_id", "workitem_id", "work_log_id"), destructive=True),
    Action("mine", (), ("date_from", "date_to"), read=True),
    Action("report", ("project_id",), ("date_from", "date_to", "member_id", "include_entries"), read=True),
)

FOOTER = "duration in minutes; dates YYYY-MM-DD. mine: your time, all projects. report: per member and work item."

LEGACY = {
    "list_work_logs": "list",
    "create_work_log": "create",
    "update_work_log": "update",
    "delete_work_log": "delete",
}


class WorkLogReports(BaseResource):
    """The time report endpoints, which plane-sdk does not cover: same base URL, session and auth as its resources."""

    def __init__(self, config: Any) -> None:
        super().__init__(config, "/workspaces/")

    def mine(self, workspace_slug: str, params: Mapping[str, Any] | None = None) -> Any:
        return self._get(f"{workspace_slug}/my-worklogs", params=params)

    def report(self, workspace_slug: str, project_id: str, params: Mapping[str, Any] | None = None) -> Any:
        return self._get(f"{workspace_slug}/projects/{project_id}/worklog-report", params=params)


def work_log_reports(client: Any) -> WorkLogReports:
    return WorkLogReports(client.config)


def _range(date_from: str, date_to: str) -> dict[str, str]:
    return {key: value for key, value in (("date_from", date_from), ("date_to", date_to)) if value}


def register(mcp: FastMCP) -> None:
    @mcp.tool(
        name=NAME,
        description=build_description("Time logged against a work item, and time reports.", ACTIONS, FOOTER),
        annotations=build_annotations(TITLE, ACTIONS),
    )
    @plan_gated("Time tracking")
    def work_log(
        action: Literal["list", "create", "update", "delete", "mine", "report"],
        project_id: str = "",
        workitem_id: str = "",
        work_log_id: str = "",
        duration: int = 0,
        description: str = "",
        logged_on: str = "",
        date_from: str = "",
        date_to: str = "",
        member_id: str = "",
        include_entries: bool = False,
    ) -> WorkItemWorkLog | list[WorkItemWorkLog] | dict[str, Any] | str | None:
        client, workspace_slug = get_plane_client_context()

        if action == "mine":
            return work_log_reports(client).mine(workspace_slug, params=_range(date_from, date_to))

        if action == "report":
            if not project_id:
                return missing(action, "project_id")
            params: dict[str, str] = _range(date_from, date_to)
            if member_id:
                params["member_id"] = member_id
            if include_entries:
                params["include_entries"] = "true"
            return work_log_reports(client).report(workspace_slug, project_id, params=params)

        if error := needs(action, project_id=project_id, workitem_id=workitem_id):
            return error

        if action == "list":
            return client.work_items.work_logs.list(
                workspace_slug=workspace_slug,
                project_id=project_id,
                work_item_id=workitem_id,
            )

        payload: dict[str, object] = {}
        if duration:
            payload["duration"] = duration
        if description:
            payload["description"] = description
        if logged_on:
            payload["logged_on"] = logged_on

        if action == "create":
            if not duration:
                return missing(action, "duration")
            return client.work_items.work_logs.create(
                workspace_slug=workspace_slug,
                project_id=project_id,
                work_item_id=workitem_id,
                data=payload,
            )

        if not work_log_id:
            return missing(action, "work_log_id")

        if action == "update":
            return client.work_items.work_logs.update(
                workspace_slug=workspace_slug,
                project_id=project_id,
                work_item_id=workitem_id,
                work_log_id=work_log_id,
                data=payload,
            )

        client.work_items.work_logs.delete(
            workspace_slug=workspace_slug,
            project_id=project_id,
            work_item_id=workitem_id,
            work_log_id=work_log_id,
        )
        return None
