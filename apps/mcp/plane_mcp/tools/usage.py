"""Usage: what coding jobs and agent turns used (tokens, model, duration, estimated cost), and monthly caps."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any, Literal

from fastmcp import FastMCP
from plane.api.base_resource import BaseResource
from plane.errors.errors import HttpError

from plane_mcp.client import get_plane_client_context
from plane_mcp.toolkit import Action, build_annotations, build_description, needs, one_of, page_params
from plane_mcp.tools.coding_job import _refusal

NAME = "usage"
TITLE = "Usage and caps"

GROUPS = ("month", "member", "agent", "project", "model", "kind", "source")
KINDS = ("coding_job", "agent_turn")
SCOPES = ("workspace", "member")
RANGE = ("from_month", "to_month")

ACTIONS = (
    Action("mine", (), ("group_by", *RANGE, "kind"), read=True, note="your own usage and the caps that apply to you"),
    Action(
        "summary",
        (),
        ("group_by", *RANGE, "kind", "member_id", "project_id", "agent"),
        read=True,
        note="workspace admins",
    ),
    Action(
        "records",
        (),
        (*RANGE, "kind", "member_id", "project_id", "cursor", "per_page"),
        read=True,
        note="one per job or turn; yours, or all for admins",
    ),
    Action("caps", (), read=True, note="workspace admins"),
    Action(
        "set_cap",
        ("scope",),
        ("member_id", "max_tokens", "max_cost_usd", "max_coding_jobs"),
        note="workspace admins; replaces the cap for that scope and member",
    ),
    Action("remove_cap", ("cap_id",), destructive=True, note="workspace admins"),
    Action("job", ("project_id", "workitem_id", "job_id"), read=True, note="one coding job's; its starter or admins"),
)

# Kept short: the whole listing has a size budget (tests/tools/test_conformance.py).
FOOTER = (
    f"group_by: {', '.join(GROUPS)} (mine: not member). Months are YYYY-MM in the workspace time zone; default this "
    "month (6 months by month). Tokens are input + output; cost is estimated from the instance price table and null "
    "until a model is priced; untracked_runs reported no tokens. scope member without member_id is everyone's "
    "default; a missing max_* is no limit. Starting over a cap answers USAGE_CAP_REACHED."
)

LEGACY: dict[str, str] = {}


class Usage(BaseResource):
    """The usage endpoints, which plane-sdk does not cover."""

    def __init__(self, config: Any) -> None:
        super().__init__(config, "/workspaces/")

    def mine(self, workspace_slug: str, params: Mapping[str, Any] | None = None) -> Any:
        return self._get(f"{workspace_slug}/usage/me", params=params)

    def summary(self, workspace_slug: str, params: Mapping[str, Any] | None = None) -> Any:
        return self._get(f"{workspace_slug}/usage/summary", params=params)

    def records(self, workspace_slug: str, params: Mapping[str, Any] | None = None) -> Any:
        return self._get(f"{workspace_slug}/usage/records", params=params)

    def caps(self, workspace_slug: str) -> Any:
        return self._get(f"{workspace_slug}/usage/caps")

    def set_cap(self, workspace_slug: str, data: Mapping[str, Any]) -> Any:
        return self._post(f"{workspace_slug}/usage/caps", data)

    def remove_cap(self, workspace_slug: str, cap_id: str) -> None:
        self._delete(f"{workspace_slug}/usage/caps/{cap_id}")

    def job(self, workspace_slug: str, project_id: str, work_item_id: str, job_id: str) -> Any:
        return self._get(f"{workspace_slug}/projects/{project_id}/work-items/{work_item_id}/coding-jobs/{job_id}/usage")


def usage_api(client: Any) -> Usage:
    return Usage(client.config)


def register(mcp: FastMCP) -> None:
    @mcp.tool(
        name=NAME,
        description=build_description(
            "Usage of coding jobs and agents: tokens, model, duration, estimated cost; monthly caps.", ACTIONS, FOOTER
        ),
        annotations=build_annotations(TITLE, ACTIONS),
    )
    def usage(
        action: Literal["mine", "summary", "records", "caps", "set_cap", "remove_cap", "job"],
        group_by: str = "",
        from_month: str = "",
        to_month: str = "",
        kind: str = "",
        member_id: str = "",
        project_id: str = "",
        agent: str = "",
        workitem_id: str = "",
        job_id: str = "",
        cap_id: str = "",
        scope: str = "",
        # 0 is a real limit (nothing allowed), so unset is None.
        max_tokens: int | None = None,
        max_cost_usd: float | None = None,
        max_coding_jobs: int | None = None,
        cursor: str = "",
        per_page: int = 0,
    ) -> dict[str, Any] | list[dict[str, Any]] | str | None:
        if error := (
            one_of("group_by", group_by, GROUPS) or one_of("kind", kind, KINDS) or one_of("scope", scope, SCOPES)
        ):
            return error
        if action == "mine" and group_by == "member":
            return "Error: action 'mine' cannot group by member."
        if action == "set_cap":
            if error := needs(action, scope=scope):
                return error
            if scope == "workspace" and member_id:
                return "Error: a workspace cap is not for one member; leave member_id out."
            if max_tokens is None and max_cost_usd is None and max_coding_jobs is None:
                return "Error: action 'set_cap' needs at least one of max_tokens, max_cost_usd, max_coding_jobs."
        elif action == "remove_cap":
            if error := needs(action, cap_id=cap_id):
                return error
        elif action == "job":
            if error := needs(action, project_id=project_id, workitem_id=workitem_id, job_id=job_id):
                return error
        client, workspace_slug = get_plane_client_context()
        api = usage_api(client)
        months = {"from": from_month, "to": to_month}
        try:
            if action == "mine":
                return api.mine(workspace_slug, page_params(group_by=group_by, kind=kind, **months))
            if action == "summary":
                params = page_params(
                    group_by=group_by, kind=kind, member=member_id, project=project_id, agent=agent, **months
                )
                return api.summary(workspace_slug, params)
            if action == "records":
                params = page_params(cursor, per_page, kind=kind, member=member_id, project=project_id, **months)
                return api.records(workspace_slug, params)
            if action == "caps":
                return api.caps(workspace_slug)
            if action == "set_cap":
                data: dict[str, Any] = {
                    "scope": scope,
                    "max_tokens": max_tokens,
                    "max_cost_usd": max_cost_usd,
                    "max_coding_jobs": max_coding_jobs,
                }
                if member_id:
                    data["member"] = member_id
                return api.set_cap(workspace_slug, data)
            if action == "remove_cap":
                api.remove_cap(workspace_slug, cap_id)
                return None
            return api.job(workspace_slug, project_id, workitem_id, job_id)
        except HttpError as exc:
            if refusal := _refusal(exc):
                return refusal
            raise
