"""SLA policies on customer requests, the timers they put on each request, and the SLA report."""

from __future__ import annotations

import json
from collections.abc import Mapping
from typing import Any, Literal

from fastmcp import FastMCP
from plane.api.base_resource import BaseResource
from plane.errors.errors import HttpError

from plane_mcp.client import get_plane_client_context
from plane_mcp.toolkit import (
    Action,
    IdList,
    build_annotations,
    build_description,
    coerce_list,
    needs,
    one_of,
    page_params,
)

NAME = "sla"
TITLE = "SLA policies and timers"

TIMER_STATUSES = ("open", "closed", "running", "warning", "paused", "breached", "met")

ACTIONS = (
    Action("policies", read=True),
    Action("get_policy", ("policy_id",), read=True),
    Action("create_policy", ("policy",)),
    Action("update_policy", ("policy_id", "policy")),
    Action("delete_policy", ("policy_id",), destructive=True),
    Action("reorder", ("policy_ids",), note="every policy, in the order to try"),
    Action(
        "timers",
        (),
        (
            "status",
            "policy_id",
            "customer_id",
            "customer_request_id",
            "workitem_id",
            "project_id",
            "cursor",
            "per_page",
        ),
        read=True,
    ),
    Action("timer", ("timer_id",), read=True),
    Action("item_timers", ("project_id", "workitem_id"), read=True),
    Action("report", (), ("from_date", "to_date", "policy_id", "customer_id"), read=True),
)

FOOTER = (
    "policy is a JSON object: name, first_response_minutes, resolution_minutes, match {customer_ids, "
    "customer_properties [{property_id, values}], priorities, project_ids}, use_business_hours, timezone, "
    'business_hours [{"weekday":0-6,"start":"09:00","end":"17:00"}], holidays ["YYYY-MM-DD"], pause_states '
    "[{state_id} or {name, group}], warning_percent, escalation {channel_id, notify_assignees, on_warning, on_breach}, "
    "enabled. First matching policy wins. Dates YYYY-MM-DD. Timers, report: admins."
)

LEGACY: dict[str, str] = {}


class SLA(BaseResource):
    """The SLA endpoints, which plane-sdk does not cover: same base URL, session and auth as its resources."""

    def __init__(self, config: Any) -> None:
        super().__init__(config, "/workspaces/")

    def policies(self, workspace_slug: str) -> Any:
        return self._get(f"{workspace_slug}/sla-policies")

    def get_policy(self, workspace_slug: str, policy_id: str) -> Any:
        return self._get(f"{workspace_slug}/sla-policies/{policy_id}")

    def create_policy(self, workspace_slug: str, data: Mapping[str, Any]) -> Any:
        return self._post(f"{workspace_slug}/sla-policies", data)

    def update_policy(self, workspace_slug: str, policy_id: str, data: Mapping[str, Any]) -> Any:
        return self._patch(f"{workspace_slug}/sla-policies/{policy_id}", data)

    def delete_policy(self, workspace_slug: str, policy_id: str) -> None:
        self._delete(f"{workspace_slug}/sla-policies/{policy_id}")

    def reorder(self, workspace_slug: str, data: Mapping[str, Any]) -> Any:
        return self._post(f"{workspace_slug}/sla-policies/reorder", data)

    def timers(self, workspace_slug: str, params: Mapping[str, Any] | None = None) -> Any:
        return self._get(f"{workspace_slug}/sla/timers", params=params)

    def timer(self, workspace_slug: str, timer_id: str) -> Any:
        return self._get(f"{workspace_slug}/sla/timers/{timer_id}")

    def item_timers(self, workspace_slug: str, project_id: str, workitem_id: str) -> Any:
        return self._get(f"{workspace_slug}/projects/{project_id}/work-items/{workitem_id}/sla")

    def report(self, workspace_slug: str, params: Mapping[str, Any] | None = None) -> Any:
        return self._get(f"{workspace_slug}/sla/report", params=params)


def sla_api(client: Any) -> SLA:
    return SLA(client.config)


def _refusal(exc: HttpError) -> str | None:
    """The API's own reason for a refusal a caller can act on (an invalid policy names each field that is wrong)."""
    body = exc.response
    if exc.status_code not in (400, 403, 404) or not isinstance(body, dict) or "error" not in body:
        return None
    message = f"Error: {body['error']}"
    if body.get("code"):
        message += f" ({body['code']})"
    if body.get("errors"):
        message += f" {json.dumps(body['errors'], separators=(',', ':'))}"
    return message


def _json(name: str, text: str, kind: type) -> tuple[Any, str | None]:
    try:
        value = json.loads(text)
    except ValueError as error:
        return None, f"Error: {name} is not valid JSON ({error.msg})."
    if not isinstance(value, kind):
        return None, f"Error: {name} must be a JSON {'array' if kind is list else 'object'}."
    return value, None


def register(mcp: FastMCP) -> None:
    @mcp.tool(
        name=NAME,
        description=build_description("SLA policies, per-request timers and the breach report.", ACTIONS, FOOTER),
        annotations=build_annotations(TITLE, ACTIONS),
    )
    def sla(
        action: Literal[
            "policies",
            "get_policy",
            "create_policy",
            "update_policy",
            "delete_policy",
            "reorder",
            "timers",
            "timer",
            "item_timers",
            "report",
        ],
        policy_id: str = "",
        policy: str = "",
        policy_ids: IdList = "",
        timer_id: str = "",
        project_id: str = "",
        workitem_id: str = "",
        customer_id: str = "",
        customer_request_id: str = "",
        status: str = "",
        from_date: str = "",
        to_date: str = "",
        cursor: str = "",
        per_page: int = 0,
    ) -> dict[str, Any] | list[Any] | str | None:
        if error := one_of("status", status, TIMER_STATUSES):
            return error
        client, workspace_slug = get_plane_client_context()
        api = sla_api(client)
        try:
            if action == "policies":
                return api.policies(workspace_slug)
            if action in ("create_policy", "update_policy"):
                if action == "update_policy" and (error := needs(action, policy_id=policy_id)):
                    return error
                if error := needs(action, policy=policy):
                    return error
                data, error = _json("policy", policy, dict)
                if error:
                    return error
                if action == "create_policy":
                    return api.create_policy(workspace_slug, data)
                if not data:
                    return "Error: action 'update_policy' needs at least one field to change."
                return api.update_policy(workspace_slug, policy_id, data)
            if action == "reorder":
                ids = coerce_list(policy_ids)
                if error := needs(action, policy_ids=ids):
                    return error
                return api.reorder(workspace_slug, {"policy_ids": ids})
            if action == "timers":
                params = page_params(
                    cursor,
                    per_page,
                    status=status,
                    policy_id=policy_id,
                    customer_id=customer_id,
                    customer_request_id=customer_request_id,
                    work_item_id=workitem_id,
                    project_id=project_id,
                )
                return api.timers(workspace_slug, params=params)
            if action == "report":
                params = page_params(
                    "", 0, **{"from": from_date, "to": to_date, "policy_id": policy_id, "customer_id": customer_id}
                )
                return api.report(workspace_slug, params=params)
            if action == "timer":
                if error := needs(action, timer_id=timer_id):
                    return error
                return api.timer(workspace_slug, timer_id)
            if action == "item_timers":
                if error := needs(action, project_id=project_id, workitem_id=workitem_id):
                    return error
                return api.item_timers(workspace_slug, project_id, workitem_id)
            if error := needs(action, policy_id=policy_id):
                return error
            if action == "get_policy":
                return api.get_policy(workspace_slug, policy_id)
            api.delete_policy(workspace_slug, policy_id)
            return {"deleted": policy_id}
        except HttpError as exc:
            if refusal := _refusal(exc):
                return refusal
            raise
