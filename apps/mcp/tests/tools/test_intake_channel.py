"""intake_channel: what reaches the API, how config is read, and how refusals read."""

from __future__ import annotations

import pytest
from plane.errors.errors import HttpError

from plane_mcp.middleware import ValidateActionArguments


def test_list_and_get(registered, spy):
    registered["intake_channel"].fn(action="list", project_id="p-1")
    registered["intake_channel"].fn(action="get", project_id="p-1", channel_id="c-1")
    assert spy.recorder.methods == ["intake_channels.list", "intake_channels.retrieve"]
    assert spy.recorder.calls[1].kwargs == {"workspace_slug": "acme", "project_id": "p-1", "channel_id": "c-1"}


def test_create_sends_kind_name_and_config(registered, spy):
    spy.returns["intake_channels.create"] = {"id": "c-1", "token": "inb_x"}
    result = registered["intake_channel"].fn(
        action="create",
        project_id="p-1",
        kind="imap",
        name="  Support  ",
        config='{"imap_host": "imap.example.com", "imap_username": "s@example.com", "imap_password": "pw"}',
    )
    call = spy.recorder.only()
    assert call.method == "intake_channels.create"
    assert call.kwargs["data"] == {
        "imap_host": "imap.example.com",
        "imap_username": "s@example.com",
        "imap_password": "pw",
        "name": "Support",
        "kind": "imap",
    }
    assert result["token"] == "inb_x"


def test_the_description_says_the_token_is_shown_once(registered):
    description = registered["intake_channel"].description
    assert "token once" in description and "never store" in description and "write-only" in description
    # Both secrets are named as write-only, and how to tell one is set.
    assert "has_password" in description and "has_signing_key" in description


def test_a_refused_secret_is_not_echoed(registered, spy):
    spy.returns["intake_channels.update"] = HttpError(
        "HTTP 400",
        400,
        {
            "error": "The request is not valid.",
            "errors": {"imap_password": ["Ensure this field has no more than 1024."]},
        },
    )
    result = registered["intake_channel"].fn(
        action="update", project_id="p-1", channel_id="c-1", config='{"imap_password": "hunter2-secret"}'
    )
    assert result.startswith("Error: The request is not valid.")
    assert "hunter2-secret" not in result


@pytest.mark.parametrize("config", ["not json", "[1, 2]", '"text"'])
def test_bad_config_is_refused_before_any_request(config, registered, spy):
    result = registered["intake_channel"].fn(action="update", project_id="p-1", channel_id="c-1", config=config)
    assert result == "Error: config must be a JSON object."
    assert not spy.recorder.calls


def test_update_needs_something_to_change(registered, spy):
    result = registered["intake_channel"].fn(action="update", project_id="p-1", channel_id="c-1")
    assert result.startswith("Error:") and not spy.recorder.calls


def test_update_sends_only_what_was_given(registered, spy):
    registered["intake_channel"].fn(
        action="update", project_id="p-1", channel_id="c-1", config='{"auto_apply_suggestions": true}'
    )
    assert spy.recorder.only().kwargs["data"] == {"auto_apply_suggestions": True}


@pytest.mark.parametrize("command", ["rotate", "test", "poll"])
def test_commands(command, registered, spy):
    registered["intake_channel"].fn(action=command, project_id="p-1", channel_id="c-1")
    call = spy.recorder.only()
    assert call.method == "intake_channels.command" and call.kwargs["command"] == command


def test_delete_answers_none(registered, spy):
    assert registered["intake_channel"].fn(action="delete", project_id="p-1", channel_id="c-1") is None
    assert spy.recorder.methods == ["intake_channels.delete"]


def test_messages_pages_with_before(registered, spy):
    registered["intake_channel"].fn(
        action="messages", project_id="p-1", channel_id="c-1", before="2026-12-01T00:00:00Z"
    )
    assert spy.recorder.only().kwargs["params"] == {"before": "2026-12-01T00:00:00Z"}


def test_suggestions(registered, spy):
    tool = registered["intake_channel"].fn
    tool(action="suggestions", project_id="p-1", workitem_id="w-1")
    tool(action="suggest", project_id="p-1", workitem_id="w-1")
    tool(action="apply_suggestion", project_id="p-1", workitem_id="w-1", suggestion_id="s-1")
    tool(action="dismiss_suggestion", project_id="p-1", workitem_id="w-1", suggestion_id="s-1")
    assert spy.recorder.methods == [
        "intake_channels.suggestions",
        "intake_channels.suggest",
        "intake_channels.decide",
        "intake_channels.decide",
    ]
    assert [call.kwargs["verb"] for call in spy.recorder.calls[2:]] == ["apply", "dismiss"]


@pytest.mark.parametrize(
    ("args", "missing"),
    [
        ({"action": "list"}, "project_id"),
        ({"action": "create", "project_id": "p-1", "name": "x"}, "kind"),
        ({"action": "get", "project_id": "p-1"}, "channel_id"),
        ({"action": "apply_suggestion", "project_id": "p-1", "workitem_id": "w-1"}, "suggestion_id"),
        ({"action": "suggestions", "project_id": "p-1"}, "workitem_id"),
    ],
)
def test_a_missing_argument_is_named_before_any_request(args, missing, registered, spy):
    result = registered["intake_channel"].fn(**args)
    assert result.startswith("Error:") and missing in result
    assert not spy.recorder.calls


def test_an_argument_the_action_does_not_take_is_refused():
    message = ValidateActionArguments().rejection(
        "intake_channel", {"action": "list", "project_id": "p-1", "channel_id": "c-1"}
    )
    assert message and "channel_id" in message


def test_a_refusal_is_answered_with_its_code(registered, spy):
    spy.returns["intake_channels.create"] = HttpError(
        "HTTP 409", 409, {"error": "Turn on Intake for this project first.", "code": "INTAKE_DISABLED"}
    )
    result = registered["intake_channel"].fn(action="create", project_id="p-1", kind="form", name="F")
    assert result == "Error: Turn on Intake for this project first. (INTAKE_DISABLED)"


def test_a_used_up_ai_budget_is_answered_readably(registered, spy):
    spy.returns["intake_channels.suggest"] = HttpError(
        "HTTP 429",
        429,
        {"error": "This project used its AI triage calls for this hour. Try again later.", "code": "AI_BUDGET_USED"},
    )
    result = registered["intake_channel"].fn(action="suggest", project_id="p-1", workitem_id="w-1")
    assert result == "Error: This project used its AI triage calls for this hour. Try again later. (AI_BUDGET_USED)"


def test_a_member_marking_a_duplicate_is_told_it_needs_an_admin(registered, spy):
    spy.returns["intake_channels.decide"] = HttpError(
        "HTTP 403", 403, {"error": "Only project admins can mark an intake item as a duplicate.", "code": "ADMIN_ONLY"}
    )
    result = registered["intake_channel"].fn(
        action="apply_suggestion", project_id="p-1", workitem_id="w-1", suggestion_id="s-1"
    )
    assert result == "Error: Only project admins can mark an intake item as a duplicate. (ADMIN_ONLY)"


def test_the_description_says_duplicates_need_an_admin(registered):
    description = registered["intake_channel"].description
    assert "duplicate: admins only" in description and "hourly budget" in description
