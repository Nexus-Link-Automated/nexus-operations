"""sla: what reaches the API, and how its refusals read."""

from __future__ import annotations

from plane.errors.errors import HttpError

POLICY = '{"name": "Gold", "first_response_minutes": 60, "match": {"priorities": ["urgent"]}}'


def call(registered, **kwargs):
    return registered["sla"].fn(**kwargs)


def test_policies(registered, spy):
    call(registered, action="policies")
    assert spy.recorder.only().method == "sla.policies"


def test_create_policy_parses_the_json(registered, spy):
    call(registered, action="create_policy", policy=POLICY)
    recorded = spy.recorder.only()
    assert recorded.method == "sla.create_policy"
    assert recorded.kwargs["data"] == {
        "name": "Gold",
        "first_response_minutes": 60,
        "match": {"priorities": ["urgent"]},
    }


def test_update_policy(registered, spy):
    call(registered, action="update_policy", policy_id="p", policy='{"warning_percent": 70}')
    recorded = spy.recorder.only()
    assert recorded.method == "sla.update_policy" and recorded.kwargs["policy_id"] == "p"
    assert recorded.kwargs["data"] == {"warning_percent": 70}


def test_update_needs_something_to_change(registered, spy):
    assert call(registered, action="update_policy", policy_id="p", policy="{}").startswith("Error:")
    assert call(registered, action="update_policy", policy='{"name": "x"}').startswith("Error:")
    assert not spy.recorder.calls


def test_bad_json_is_refused_before_any_request(registered, spy):
    assert call(registered, action="create_policy", policy="{name: x}").startswith("Error: policy is not valid JSON")
    assert call(registered, action="create_policy", policy="[]") == "Error: policy must be a JSON object."
    assert not spy.recorder.calls


def test_reorder_takes_an_array_json_or_commas(registered, spy):
    call(registered, action="reorder", policy_ids=["a", "b"])
    call(registered, action="reorder", policy_ids='["a", "b"]')
    call(registered, action="reorder", policy_ids="a, b")
    assert [c.kwargs["data"] for c in spy.recorder.calls] == [{"policy_ids": ["a", "b"]}] * 3
    assert call(registered, action="reorder", policy_ids="").startswith("Error:")


def test_get_and_delete(registered, spy):
    call(registered, action="get_policy", policy_id="p")
    assert call(registered, action="delete_policy", policy_id="p") == {"deleted": "p"}
    assert [c.method for c in spy.recorder.calls] == ["sla.get_policy", "sla.delete_policy"]


def test_timers_filters(registered, spy):
    call(registered, action="timers", status="breached", customer_id="c", workitem_id="w", per_page=10)
    assert spy.recorder.only().kwargs["params"] == {
        "per_page": 10,
        "status": "breached",
        "customer_id": "c",
        "work_item_id": "w",
    }


def test_timer_status_is_checked(registered, spy):
    result = call(registered, action="timers", status="late")
    assert result.startswith("Error: status must be one of") and not spy.recorder.calls


def test_timer_and_item_timers(registered, spy):
    call(registered, action="timer", timer_id="t")
    call(registered, action="item_timers", project_id="p", workitem_id="w")
    first, second = spy.recorder.calls
    assert first.method == "sla.timer" and first.kwargs["timer_id"] == "t"
    assert second.method == "sla.item_timers" and second.kwargs["workitem_id"] == "w"
    assert call(registered, action="item_timers", project_id="p").startswith("Error:")


def test_report_dates(registered, spy):
    call(registered, action="report", from_date="2026-01-01", to_date="2026-01-31", policy_id="p")
    assert spy.recorder.only().kwargs["params"] == {"from": "2026-01-01", "to": "2026-01-31", "policy_id": "p"}


def test_a_refusal_reads_as_the_api_said(registered, spy):
    body = {
        "error": "The SLA policy is not valid.",
        "code": "INVALID_SLA_POLICY",
        "errors": {"business_hours": "give at least one open interval, or use 24/7."},
    }
    spy.returns["sla.create_policy"] = HttpError("HTTP 400", 400, body)
    result = call(registered, action="create_policy", policy=POLICY)
    assert result.startswith("Error: The SLA policy is not valid. (INVALID_SLA_POLICY)")
    assert "business_hours" in result


def test_forbidden_for_members(registered, spy):
    spy.returns["sla.report"] = HttpError("HTTP 403", 403, {"error": "Only workspace admins can see the SLA report."})
    assert call(registered, action="report") == "Error: Only workspace admins can see the SLA report."


def test_a_server_error_is_raised(registered, spy):
    import pytest

    spy.returns["sla.policies"] = HttpError("HTTP 500", 500, {"error": "boom"})
    with pytest.raises(HttpError):
        call(registered, action="policies")
