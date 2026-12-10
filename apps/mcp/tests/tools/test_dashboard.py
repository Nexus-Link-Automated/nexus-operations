"""dashboard: what reaches the API for each action, and how its refusals read."""

from __future__ import annotations

import pytest
from plane.errors.errors import HttpError

from plane_mcp.middleware import ValidateActionArguments


def test_widgets_and_layout_are_reads_of_the_workspace(registered, spy):
    registered["dashboard"].fn(action="widgets")
    registered["dashboard"].fn(action="layout")
    assert spy.recorder.methods == ["dashboard.widgets", "dashboard.layout"]
    assert all(call.kwargs == {"workspace_slug": "acme"} for call in spy.recorder.calls)


def test_data_sends_only_the_params_given(registered, spy):
    registered["dashboard"].fn(action="data", widget=" throughput ")
    assert spy.recorder.only().kwargs == {"workspace_slug": "acme", "widget": "throughput", "params": {}}


def test_data_sends_every_param(registered, spy):
    registered["dashboard"].fn(
        action="data",
        widget="time_logged",
        range="4w",
        date_from="2026-12-01",
        date_to="2026-12-31",
        project_ids=["p-1", "p-2"],
        group_by="project",
        limit=5,
        refresh=True,
    )
    assert spy.recorder.only().kwargs["params"] == {
        "range": "4w",
        "date_from": "2026-12-01",
        "date_to": "2026-12-31",
        "group_by": "project",
        "project_ids": "p-1,p-2",
        "limit": 5,
        "refresh": "true",
    }


def test_project_ids_may_be_a_comma_separated_string(registered, spy):
    registered["dashboard"].fn(action="data", widget="throughput", project_ids="p-1, p-2")
    assert spy.recorder.only().kwargs["params"] == {"project_ids": "p-1,p-2"}


def test_save_layout_sends_the_widgets(registered, spy):
    layout = [{"id": "a", "widget": "throughput", "size": "L", "params": {"range": "4w"}}]
    registered["dashboard"].fn(action="save_layout", widgets=layout)
    assert spy.recorder.only().kwargs == {"workspace_slug": "acme", "widgets": layout}


def test_save_layout_takes_a_json_string_and_an_empty_list(registered, spy):
    registered["dashboard"].fn(action="save_layout", widgets='[{"widget": "cycle_time"}]')
    registered["dashboard"].fn(action="save_layout", widgets=[])
    assert [call.kwargs["widgets"] for call in spy.recorder.calls] == [[{"widget": "cycle_time"}], []]


def test_reset_layout_answers_the_default_layout(registered, spy):
    spy.returns["dashboard.layout"] = {"widgets": [], "is_default": True}
    result = registered["dashboard"].fn(action="reset_layout")
    assert spy.recorder.methods == ["dashboard.reset_layout", "dashboard.layout"]
    assert result == {"widgets": [], "is_default": True}


@pytest.mark.parametrize(("args", "missing"), [({"action": "data"}, "widget"), ({"action": "save_layout"}, "widgets")])
def test_a_missing_argument_is_named_before_any_request(args, missing, registered, spy):
    result = registered["dashboard"].fn(**args)
    assert result.startswith("Error:") and missing in result
    assert not spy.recorder.calls


@pytest.mark.parametrize(
    ("args", "stray"),
    [
        ({"action": "widgets", "widget": "throughput"}, "widget"),
        ({"action": "layout", "range": "4w"}, "range"),
        ({"action": "data", "widget": "throughput", "widgets": [{"widget": "throughput"}]}, "widgets"),
        ({"action": "save_layout", "widgets": [], "limit": 3}, "limit"),
    ],
)
def test_an_argument_the_action_does_not_take_is_refused(args, stray):
    message = ValidateActionArguments().rejection("dashboard", args)
    assert message and stray in message


def test_a_refusal_reads_as_the_apis_reason(registered, spy):
    spy.returns["dashboard.data"] = HttpError(
        "HTTP 400",
        400,
        {
            "error": "The widget parameters are not valid.",
            "code": "INVALID_PARAMS",
            "errors": {"range": ["Must be one of 4w, 12w, 26w, 52w."]},
        },
    )
    result = registered["dashboard"].fn(action="data", widget="throughput", range="3w")
    assert result.startswith("Error: The widget parameters are not valid. (INVALID_PARAMS)")
    assert "range" in result


def test_a_forbidden_widget_reads_as_the_apis_reason(registered, spy):
    spy.returns["dashboard.widgets"] = HttpError("HTTP 403", 403, {"error": "You do not have permission"})
    assert registered["dashboard"].fn(action="widgets").startswith("Error: You do not have permission")


def test_an_unexpected_failure_is_raised(registered, spy):
    spy.returns["dashboard.layout"] = HttpError("HTTP 500", 500, {"error": "boom"})
    with pytest.raises(HttpError):
        registered["dashboard"].fn(action="layout")


def test_the_description_states_the_permission_rule(registered):
    description = registered["dashboard"].description
    assert "member" in description and "restricted guest" in description
    # Time follows the project time report: everyone's time on the items the caller sees, not admin-only.
    assert "time: everyone's on items you see" in description
    assert registered["dashboard"].annotations.destructiveHint is True
    assert registered["dashboard"].annotations.readOnlyHint is False
