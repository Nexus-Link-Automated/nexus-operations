"""Automation rules: a trigger, conditions and ordered actions on a project's (or the workspace's) work items."""

from __future__ import annotations

import json
from collections.abc import Mapping
from typing import Any, Literal

from fastmcp import FastMCP
from plane.api.base_resource import BaseResource
from plane.errors.errors import HttpError

from plane_mcp.client import get_plane_client_context
from plane_mcp.toolkit import Action, build_annotations, build_description, needs, one_of, page_params

NAME = "automation"
TITLE = "Automation rules"

RUN_STATUSES = ("queued", "running", "waiting", "not_matched", "succeeded", "failed", "skipped")
_DEFINITION = (
    "trigger_config",
    "conditions",
    "description",
    "enabled",
    "run_on_automation_events",
    "max_runs_per_hour",
)

ACTIONS = (
    Action("types", read=True),
    Action("list", (), ("project_id", "enabled", "trigger_type", "cursor", "per_page"), read=True),
    Action("get", ("rule_id",), ("project_id",), read=True),
    Action("create", ("name", "trigger_type", "actions"), ("project_id", *_DEFINITION)),
    Action("update", ("rule_id",), ("project_id", "name", "trigger_type", "actions", *_DEFINITION)),
    Action("delete", ("rule_id",), ("project_id",), destructive=True),
    Action("enable", ("rule_id",), ("project_id",)),
    Action("disable", ("rule_id",), ("project_id",)),
    Action(
        "test",
        (),
        ("rule_id", "project_id", "workitem_id", "trigger_type", "trigger_config", "conditions", "actions"),
        note="dry run; no rule_id: of the definition",
    ),
    Action("run", ("rule_id",), ("project_id", "workitem_id")),
    Action("runs", ("rule_id",), ("project_id", "run_id", "status", "workitem_id", "cursor", "per_page"), read=True),
)

FOOTER = (
    "No project_id: workspace rules. actions, trigger_config, conditions are JSON: actions "
    '[{"type", "config"}], conditions {"all" or "any": [{"field", "op", "value"}]}; schemas via types.'
)

LEGACY: dict[str, str] = {}


class Automations(BaseResource):
    """The automation endpoints, which plane-sdk does not cover: same base URL, session and auth as its resources."""

    def __init__(self, config: Any) -> None:
        super().__init__(config, "/workspaces/")

    @staticmethod
    def _rules(workspace_slug: str, project_id: str) -> str:
        scope = f"projects/{project_id}/" if project_id else ""
        return f"{workspace_slug}/{scope}automations"

    def types(self, workspace_slug: str) -> Any:
        return self._get(f"{workspace_slug}/automation-types")

    def list(self, workspace_slug: str, project_id: str, params: Mapping[str, Any] | None = None) -> Any:
        return self._get(self._rules(workspace_slug, project_id), params=params)

    def retrieve(self, workspace_slug: str, project_id: str, rule_id: str) -> Any:
        return self._get(f"{self._rules(workspace_slug, project_id)}/{rule_id}")

    def create(self, workspace_slug: str, project_id: str, data: Mapping[str, Any]) -> Any:
        return self._post(self._rules(workspace_slug, project_id), data)

    def update(self, workspace_slug: str, project_id: str, rule_id: str, data: Mapping[str, Any]) -> Any:
        return self._patch(f"{self._rules(workspace_slug, project_id)}/{rule_id}", data)

    def delete(self, workspace_slug: str, project_id: str, rule_id: str) -> None:
        self._delete(f"{self._rules(workspace_slug, project_id)}/{rule_id}")

    def test(self, workspace_slug: str, project_id: str, rule_id: str, data: Mapping[str, Any]) -> Any:
        return self._post(f"{self._rules(workspace_slug, project_id)}/{rule_id}/test", data)

    def test_draft(self, workspace_slug: str, project_id: str, data: Mapping[str, Any]) -> Any:
        return self._post(f"{self._rules(workspace_slug, project_id)}/test", data)

    def run(self, workspace_slug: str, project_id: str, rule_id: str, data: Mapping[str, Any]) -> Any:
        return self._post(f"{self._rules(workspace_slug, project_id)}/{rule_id}/run", data)

    def runs(self, workspace_slug: str, project_id: str, rule_id: str, params: Mapping[str, Any] | None = None) -> Any:
        return self._get(f"{self._rules(workspace_slug, project_id)}/{rule_id}/runs", params=params)

    def run_detail(self, workspace_slug: str, project_id: str, rule_id: str, run_id: str) -> Any:
        return self._get(f"{self._rules(workspace_slug, project_id)}/{rule_id}/runs/{run_id}")


def automations(client: Any) -> Automations:
    return Automations(client.config)


def _refusal(exc: HttpError) -> str | None:
    """The API's own reason for a refusal a caller can act on (an invalid rule names each place that is wrong)."""
    body = exc.response
    if exc.status_code not in (400, 403, 404, 409, 429) or not isinstance(body, dict) or "error" not in body:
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
        description=build_description(
            "Automation rules (trigger, conditions, actions) and their runs.", ACTIONS, FOOTER
        ),
        annotations=build_annotations(TITLE, ACTIONS),
    )
    def automation(
        action: Literal[
            "types", "list", "get", "create", "update", "delete", "enable", "disable", "test", "run", "runs"
        ],
        project_id: str = "",
        rule_id: str = "",
        run_id: str = "",
        workitem_id: str = "",
        name: str = "",
        description: str = "",
        trigger_type: str = "",
        trigger_config: str = "",
        conditions: str = "",
        actions: str = "",
        # False is a value for these, so unset is None.
        enabled: bool | None = None,
        run_on_automation_events: bool | None = None,
        max_runs_per_hour: int = 0,
        status: str = "",
        cursor: str = "",
        per_page: int = 0,
    ) -> dict[str, Any] | str | None:
        if error := one_of("status", status, RUN_STATUSES):
            return error
        client, workspace_slug = get_plane_client_context()
        api = automations(client)
        try:
            if action == "types":
                return api.types(workspace_slug)
            if action == "list":
                flag = None if enabled is None else ("true" if enabled else "false")
                params = page_params(cursor, per_page, enabled=flag, trigger_type=trigger_type)
                return api.list(workspace_slug, project_id, params=params)
            if action in ("create", "update") or (action == "test" and not rule_id):
                data: dict[str, Any] = {}
                for key, text, kind in (
                    ("actions", actions, list),
                    ("trigger_config", trigger_config, dict),
                    ("conditions", conditions, dict),
                ):
                    if text:
                        value, error = _json(key, text, kind)
                        if error:
                            return error
                        data[key] = value
                for key, value in (("name", name), ("trigger_type", trigger_type), ("description", description)):
                    if value:
                        data[key] = value
                for key, value in (("enabled", enabled), ("run_on_automation_events", run_on_automation_events)):
                    if value is not None:
                        data[key] = value
                if max_runs_per_hour:
                    data["max_runs_per_hour"] = max_runs_per_hour
                if action == "test":
                    # A rule not saved yet: what it would do now, changing nothing.
                    if not (trigger_type and actions):
                        return "Error: action 'test' requires rule_id, or trigger_type and actions (an unsaved rule)."
                    if workitem_id:
                        data["work_item_id"] = workitem_id
                    return api.test_draft(workspace_slug, project_id, data)
                if action == "create":
                    if error := needs(action, name=name, trigger_type=trigger_type, actions=actions):
                        return error
                    return api.create(workspace_slug, project_id, data)
                if error := needs(action, rule_id=rule_id):
                    return error
                if not data:
                    return "Error: action 'update' needs at least one field to change."
                return api.update(workspace_slug, project_id, rule_id, data)

            if error := needs(action, rule_id=rule_id):
                return error
            if action == "get":
                return api.retrieve(workspace_slug, project_id, rule_id)
            if action == "delete":
                api.delete(workspace_slug, project_id, rule_id)
                return {"deleted": rule_id}
            if action in ("enable", "disable"):
                return api.update(workspace_slug, project_id, rule_id, {"enabled": action == "enable"})
            if action in ("test", "run"):
                data = {"work_item_id": workitem_id} if workitem_id else {}
                call = api.test if action == "test" else api.run
                return call(workspace_slug, project_id, rule_id, data)
            if run_id:
                return api.run_detail(workspace_slug, project_id, rule_id, run_id)
            params = page_params(cursor, per_page, status=status, work_item_id=workitem_id)
            return api.runs(workspace_slug, project_id, rule_id, params=params)
        except HttpError as exc:
            if refusal := _refusal(exc):
                return refusal
            raise
