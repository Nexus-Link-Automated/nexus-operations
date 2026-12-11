"""usage: what reaches the API, what is refused before any request, and how refusals read."""

from __future__ import annotations

import pytest
from plane.errors.errors import HttpError

from plane_mcp.middleware import ValidateActionArguments


def test_mine_sends_the_range_and_grouping(registered, spy):
    spy.returns["usage.mine"] = {"totals": {"tokens": 10}, "caps": []}
    result = registered["usage"].fn(action="mine", group_by="agent", from_month="2026-10", to_month="2026-12")
    call = spy.recorder.only()
    assert call.method == "usage.mine"
    assert call.kwargs == {
        "workspace_slug": "acme",
        "params": {"group_by": "agent", "from": "2026-10", "to": "2026-12"},
    }
    assert result["totals"]["tokens"] == 10


def test_mine_with_nothing_set_sends_no_params(registered, spy):
    registered["usage"].fn(action="mine")
    assert spy.recorder.only().kwargs == {"workspace_slug": "acme", "params": None}


def test_summary_maps_the_filters_to_the_api_names(registered, spy):
    registered["usage"].fn(
        action="summary", group_by="member", kind="coding_job", member_id="u-1", project_id="p-1", agent="codex"
    )
    assert spy.recorder.only().kwargs == {
        "workspace_slug": "acme",
        "params": {"group_by": "member", "kind": "coding_job", "member": "u-1", "project": "p-1", "agent": "codex"},
    }


def test_records_pages_with_the_cursor(registered, spy):
    registered["usage"].fn(action="records", cursor="50:1:0", per_page=50, member_id="u-1")
    assert spy.recorder.only().kwargs == {
        "workspace_slug": "acme",
        "params": {"cursor": "50:1:0", "per_page": 50, "member": "u-1"},
    }


def test_caps_and_remove_cap(registered, spy):
    registered["usage"].fn(action="caps")
    assert registered["usage"].fn(action="remove_cap", cap_id="c-1") is None
    assert spy.recorder.methods == ["usage.caps", "usage.remove_cap"]
    assert spy.recorder.calls[1].kwargs == {"workspace_slug": "acme", "cap_id": "c-1"}


def test_set_cap_sends_every_limit_with_unset_ones_as_no_limit(registered, spy):
    registered["usage"].fn(action="set_cap", scope="member", member_id="u-1", max_tokens=0, max_coding_jobs=5)
    assert spy.recorder.only().kwargs == {
        "workspace_slug": "acme",
        "data": {
            "scope": "member",
            "member": "u-1",
            "max_tokens": 0,
            "max_cost_usd": None,
            "max_coding_jobs": 5,
        },
    }


def test_job_reaches_the_job_usage_endpoint(registered, spy):
    registered["usage"].fn(action="job", project_id="p-1", workitem_id="w-1", job_id="j-1")
    call = spy.recorder.only()
    assert (call.method, call.kwargs) == (
        "usage.job",
        {"workspace_slug": "acme", "project_id": "p-1", "work_item_id": "w-1", "job_id": "j-1"},
    )


@pytest.mark.parametrize(
    ("args", "expected"),
    [
        ({"action": "set_cap", "scope": "member"}, "at least one of"),
        ({"action": "set_cap", "max_tokens": 5}, "scope"),
        ({"action": "set_cap", "scope": "workspace", "member_id": "u-1", "max_tokens": 5}, "not for one member"),
        ({"action": "set_cap", "scope": "team", "max_tokens": 5}, "scope must be one of"),
        ({"action": "summary", "group_by": "week"}, "group_by must be one of"),
        ({"action": "mine", "group_by": "member"}, "cannot group by member"),
        ({"action": "records", "kind": "job"}, "kind must be one of"),
        ({"action": "remove_cap"}, "cap_id"),
        ({"action": "job", "project_id": "p-1", "workitem_id": "w-1"}, "job_id"),
    ],
)
def test_bad_arguments_are_refused_before_any_request(args, expected, registered, spy):
    result = registered["usage"].fn(**args)
    assert result.startswith("Error:") and expected in result
    assert not spy.recorder.calls


@pytest.mark.parametrize(
    ("args", "stray"),
    [
        ({"action": "caps", "scope": "member"}, "scope"),
        ({"action": "mine", "member_id": "u-1"}, "member_id"),
        ({"action": "remove_cap", "cap_id": "c-1", "max_tokens": 1}, "max_tokens"),
    ],
)
def test_an_argument_the_action_does_not_take_is_refused(args, stray):
    message = ValidateActionArguments().rejection("usage", args)
    assert message is not None and stray in message


def test_a_refusal_reads_with_its_code(registered, spy):
    spy.returns["usage.summary"] = HttpError(
        "HTTP 403", 403, {"error": "Only workspace admins can see the workspace's usage and caps."}
    )
    result = registered["usage"].fn(action="summary")
    assert result == "Error: Only workspace admins can see the workspace's usage and caps."


def test_the_cap_refusal_of_a_coding_job_start_is_passed_on(registered, spy):
    body = {"error": "Your monthly usage cap is reached.", "code": "USAGE_CAP_REACHED", "cap": {"measure": "tokens"}}
    spy.returns["coding_jobs.create"] = HttpError("HTTP 403", 403, body)
    result = registered["coding_job"].fn(
        action="start", project_id="p-1", workitem_id="w-1", job_action="fix_bug", agent="codex"
    )
    assert result == "Error: Your monthly usage cap is reached. (USAGE_CAP_REACHED)"
