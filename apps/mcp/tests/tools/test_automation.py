"""automation: what reaches the API, and how its refusals read."""

from __future__ import annotations

import json

import pytest

from plane.errors.errors import HttpError

ACTIONS = '[{"type": "set_priority", "config": {"priority": "high"}}]'


def call(registered, **kwargs):
    return registered["automation"].fn(**kwargs)


def test_types(registered, spy):
    call(registered, action="types")
    assert spy.recorder.only().method == "automations.types"


def test_create_project_rule_parses_the_json(registered, spy):
    call(
        registered,
        action="create",
        project_id="p",
        name="Escalate",
        trigger_type="state_changed",
        trigger_config='{"to_state_group": "completed"}',
        conditions='{"all": [{"field": "priority", "op": "eq", "value": "low"}]}',
        actions=ACTIONS,
        run_on_automation_events=False,
        max_runs_per_hour=10,
    )
    recorded = spy.recorder.only()
    assert recorded.method == "automations.create" and recorded.kwargs["project_id"] == "p"
    assert recorded.kwargs["data"] == {
        "name": "Escalate",
        "trigger_type": "state_changed",
        "trigger_config": {"to_state_group": "completed"},
        "conditions": {"all": [{"field": "priority", "op": "eq", "value": "low"}]},
        "actions": json.loads(ACTIONS),
        "run_on_automation_events": False,
        "max_runs_per_hour": 10,
    }


def test_create_without_project_is_a_workspace_rule(registered, spy):
    call(registered, action="create", name="Requests", trigger_type="customer_request_created", actions=ACTIONS)
    assert spy.recorder.only().kwargs["project_id"] == ""


def test_bad_json_is_refused_before_any_request(registered, spy):
    result = call(registered, action="create", name="x", trigger_type="manual", actions="[{type: set}]")
    assert result.startswith("Error: actions is not valid JSON")
    result = call(registered, action="create", name="x", trigger_type="manual", actions='{"type": "x"}')
    assert result == "Error: actions must be a JSON array."
    result = call(registered, action="update", rule_id="r", conditions="[]")
    assert result == "Error: conditions must be a JSON object."
    assert not spy.recorder.calls


def test_update_sends_only_what_is_given(registered, spy):
    call(registered, action="update", project_id="p", rule_id="r", name="Renamed", enabled=False)
    assert spy.recorder.only().kwargs["data"] == {"name": "Renamed", "enabled": False}


def test_update_with_nothing_to_change(registered, spy):
    result = call(registered, action="update", rule_id="r")
    assert result.startswith("Error:") and not spy.recorder.calls


def test_enable_and_disable(registered, spy):
    call(registered, action="enable", project_id="p", rule_id="r")
    call(registered, action="disable", project_id="p", rule_id="r")
    assert [c.kwargs["data"] for c in spy.recorder.calls] == [{"enabled": True}, {"enabled": False}]


def test_list_filters(registered, spy):
    call(registered, action="list", project_id="p", enabled=False, trigger_type="schedule", per_page=5)
    assert spy.recorder.only().kwargs["params"] == {"per_page": 5, "enabled": "false", "trigger_type": "schedule"}


def test_test_and_run_on_a_work_item(registered, spy):
    call(registered, action="test", project_id="p", rule_id="r", workitem_id="w")
    call(registered, action="run", project_id="p", rule_id="r")
    assert [(c.method, c.kwargs["data"]) for c in spy.recorder.calls] == [
        ("automations.test", {"work_item_id": "w"}),
        ("automations.run", {}),
    ]


def test_test_without_a_rule_dry_runs_the_definition_given(registered, spy):
    call(
        registered,
        action="test",
        project_id="p",
        trigger_type="state_changed",
        trigger_config='{"to_state_group": "completed"}',
        actions=ACTIONS,
        workitem_id="w",
    )
    recorded = spy.recorder.only()
    assert recorded.method == "automations.test_draft" and recorded.kwargs["project_id"] == "p"
    assert recorded.kwargs["data"] == {
        "trigger_type": "state_changed",
        "trigger_config": {"to_state_group": "completed"},
        "actions": json.loads(ACTIONS),
        "work_item_id": "w",
    }


def test_test_needs_a_rule_or_a_definition(registered, spy):
    result = call(registered, action="test", trigger_type="manual")
    assert result == "Error: action 'test' requires rule_id, or trigger_type and actions (an unsaved rule)."
    result = call(registered, action="test", trigger_type="manual", actions="not json")
    assert result.startswith("Error: actions is not valid JSON")
    assert not spy.recorder.calls


def test_runs_list_and_detail(registered, spy):
    call(registered, action="runs", project_id="p", rule_id="r", status="failed", workitem_id="w")
    call(registered, action="runs", project_id="p", rule_id="r", run_id="x")
    first, second = spy.recorder.calls
    assert first.method == "automations.runs" and first.kwargs["params"] == {"status": "failed", "work_item_id": "w"}
    assert second.method == "automations.run_detail" and second.kwargs["run_id"] == "x"


def test_waiting_runs_can_be_listed(registered, spy):
    """A run whose agent task has not answered yet is `waiting`."""
    call(registered, action="runs", project_id="p", rule_id="r", status="waiting")
    assert spy.recorder.only().kwargs["params"] == {"status": "waiting"}


def test_recipes_and_agents_come_with_the_types(registered, spy):
    served = {"triggers": [], "actions": [], "agents": [{"id": "a"}], "recipes": [{"key": "stale_item_sweep"}]}
    spy.returns["automations.types"] = served
    assert call(registered, action="types") == served


def test_a_scheduled_agent_rule_from_a_recipe(registered, spy):
    agent_task = [
        {
            "type": "run_agent_task",
            "config": {
                "agent_id": "a",
                "prompt": "Summarise {{project.name}}",
                "permission_level": "read_only",
                "output": "channel",
                "channel_id": "c",
            },
        }
    ]
    call(
        registered,
        action="create",
        project_id="p",
        name="Weekly project status",
        trigger_type="schedule",
        trigger_config='{"cron": "0 9 * * 1", "timezone": "Europe/Berlin"}',
        actions=json.dumps(agent_task),
    )
    data = spy.recorder.only().kwargs["data"]
    assert data["actions"] == agent_task and data["trigger_config"]["cron"] == "0 9 * * 1"


def test_unknown_status_is_refused(registered, spy):
    result = call(registered, action="runs", rule_id="r", status="done")
    assert result.startswith("Error: status must be one of") and not spy.recorder.calls


def test_delete(registered, spy):
    assert call(registered, action="delete", project_id="p", rule_id="r") == {"deleted": "r"}
    assert spy.recorder.only().method == "automations.delete"


def test_an_invalid_rule_names_each_problem(registered, spy):
    body = {"error": "The rule is not valid.", "code": "INVALID_RULE", "errors": {"actions[0].config.url": "private"}}
    spy.returns["automations.create"] = HttpError("HTTP 400", 400, body)
    result = call(registered, action="create", name="x", trigger_type="manual", actions=ACTIONS)
    assert result == 'Error: The rule is not valid. (INVALID_RULE) {"actions[0].config.url":"private"}'


def test_agent_session_refusal_reads_clearly(registered, spy):
    body = {
        "error": "An agent session cannot add or change a 'call_webhook' action.",
        "code": "AGENT_SESSION_NOT_ALLOWED",
    }
    spy.returns["automations.create"] = HttpError("HTTP 403", 403, body)
    result = call(registered, action="create", name="x", trigger_type="manual", actions=ACTIONS)
    assert result.endswith("(AGENT_SESSION_NOT_ALLOWED)")


AGENT_TASK = (
    '[{"type": "run_agent_task", "config": {"agent_id": "a", "prompt": "Summarise", '
    '"permission_level": "read_only", "output": "owner_dm"}}]'
)


@pytest.mark.parametrize(
    "action, method, kwargs, error",
    [
        (
            "create",
            "automations.create",
            {"name": "x", "trigger_type": "schedule", "actions": AGENT_TASK},
            "An agent session cannot add or change a 'run_agent_task' action.",
        ),
        (
            "update",
            "automations.update",
            {"rule_id": "r", "trigger_config": '{"cron": "* * * * *"}'},
            "An agent session cannot change when a rule that sends data out or runs an agent runs.",
        ),
        (
            "enable",
            "automations.update",
            {"rule_id": "r"},
            "An agent session cannot switch on a rule that runs an agent.",
        ),
    ],
)
def test_an_agent_session_cannot_set_up_an_agent_task(registered, spy, action, method, kwargs, error):
    """Through an agent session, the API refuses to let an agent leave an agent behind; the tool says why."""
    spy.returns[method] = HttpError("HTTP 403", 403, {"error": error, "code": "AGENT_SESSION_NOT_ALLOWED"})
    result = call(registered, action=action, project_id="p", **kwargs)
    assert result == f"Error: {error} (AGENT_SESSION_NOT_ALLOWED)"
    assert spy.recorder.only().method == method


def test_a_run_reserved_to_the_owner_reads_clearly(registered, spy):
    body = {
        "error": "Only admins or the rule's owner can run a rule that starts a coding job or calls a webhook.",
        "code": "RULE_RUN_NOT_ALLOWED",
    }
    spy.returns["automations.run"] = HttpError("HTTP 403", 403, body)
    result = call(registered, action="run", project_id="p", rule_id="r", workitem_id="w")
    assert result == f"Error: {body['error']} (RULE_RUN_NOT_ALLOWED)"


def test_a_server_error_is_not_swallowed(registered, spy):
    spy.returns["automations.retrieve"] = HttpError("HTTP 500", 500, {"error": "boom"})
    try:
        call(registered, action="get", rule_id="r")
    except HttpError as exc:
        assert exc.status_code == 500
    else:
        raise AssertionError("a 500 must surface as an error")
