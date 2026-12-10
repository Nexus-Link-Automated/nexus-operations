"""message: what reaches the chat routes of the public API, and how their answers and refusals read."""

from __future__ import annotations

import pytest
from plane.errors.errors import HttpError

from plane_mcp.toolkit.mentions import mention_user_ids

C = {"channel_id": "c-1"}
USER = "11111111-2222-3333-4444-555555555555"
ELEMENT = f'<mention-component entity_name="user_mention" entity_identifier="{USER}"></mention-component>'


def run(registered, **args):
    return registered["message"].fn(**args)


def calls(spy):
    """(method, path, query or body) of each request."""
    return [
        (
            call.method,
            call.kwargs["path"],
            call.kwargs["params"] if "params" in call.kwargs else call.kwargs.get("data"),
        )
        for call in spy.recorder.calls
    ]


@pytest.mark.parametrize(
    ("args", "expected"),
    [
        ({"action": "me"}, ("chat.get", "me", None)),
        ({"action": "list_channels"}, ("chat.get", "channels", {})),
        ({"action": "list_channels", "member": True}, ("chat.get", "channels", {"member": "true"})),
        (
            {"action": "list_channels", "member": False, "archived": True},
            ("chat.get", "channels", {"archived": "true", "member": "false"}),
        ),
        ({"action": "get_channel", **C}, ("chat.get", "channels/c-1", None)),
        ({"action": "archive_channel", **C}, ("chat.post", "channels/c-1/archive", None)),
        ({"action": "join", **C}, ("chat.post", "channels/c-1/join", None)),
        ({"action": "leave", **C}, ("chat.post", "channels/c-1/leave", None)),
        ({"action": "list_members", **C}, ("chat.get", "channels/c-1/members", None)),
        (
            {"action": "add_members", **C, "user_ids": ["u-1", "u-2"]},
            ("chat.post", "channels/c-1/members", {"member_ids": ["u-1", "u-2"]}),
        ),
        (
            {"action": "set_role", **C, "user_id": "u-1", "role": "admin"},
            ("chat.patch", "channels/c-1/members/u-1", {"role": "admin"}),
        ),
        ({"action": "remove_member", **C, "user_id": "u-1"}, ("chat.delete", "channels/c-1/members/u-1", None)),
        ({"action": "open_dm", "user_ids": ["u-1"]}, ("chat.post", "dms", {"member_ids": ["u-1"]})),
        ({"action": "list", **C}, ("chat.get", "channels/c-1/messages", {})),
        (
            {"action": "list", **C, "before": "m-9", "limit": 20},
            ("chat.get", "channels/c-1/messages", {"before": "m-9", "limit": 20}),
        ),
        (
            {"action": "list", **C, "thread_id": "m-1", "after": "m-2"},
            ("chat.get", "channels/c-1/messages/m-1/replies", {"after": "m-2"}),
        ),
        ({"action": "get", **C, "message_id": "m-1"}, ("chat.get", "channels/c-1/messages/m-1", None)),
        ({"action": "delete", **C, "message_id": "m-1"}, ("chat.delete", "channels/c-1/messages/m-1", None)),
        (
            {"action": "mark_read", **C, "message_id": "m-1"},
            ("chat.post", "channels/c-1/read", {"message_id": "m-1"}),
        ),
    ],
)
def test_each_action_reaches_its_route(registered, spy, args, expected):
    run(registered, **args)
    assert calls(spy) == [expected]


def test_create_channel_sends_what_is_given(registered, spy):
    run(registered, action="create_channel", name="ops")
    run(registered, action="create_channel", name="ops", kind="private", description="", project_id="p-1")
    assert [call.kwargs["data"] for call in spy.recorder.calls] == [
        {"name": "ops", "kind": "public"},
        {"name": "ops", "kind": "private", "description": "", "project": "p-1"},
    ]


def test_update_channel_sends_only_what_changes_and_none_unlinks(registered, spy):
    run(registered, action="update_channel", **C, name="renamed")
    run(registered, action="update_channel", **C, project_id="none")
    assert [(call.method, call.kwargs["data"]) for call in spy.recorder.calls] == [
        ("chat.patch", {"name": "renamed"}),
        ("chat.patch", {"project": None}),
    ]
    assert run(registered, action="update_channel", **C).startswith("Error:")
    assert len(spy.recorder.calls) == 2


def test_unarchive_reads_the_channel_back(registered, spy):
    run(registered, action="unarchive_channel", **C)
    assert calls(spy) == [("chat.delete", "channels/c-1/archive", None), ("chat.get", "channels/c-1", None)]


def test_send_renders_mention_tokens_and_replies_in_a_thread(registered, spy):
    spy.returns["chat.post"] = {"id": "m-2", "body_html": f"<p>{ELEMENT} done</p>"}
    result = run(registered, action="send", **C, body_html=f"<p>@[{USER}] done</p>", thread_id="m-1")
    call = spy.recorder.only()
    assert call.kwargs["path"] == "channels/c-1/messages"
    assert call.kwargs["data"]["parent_id"] == "m-1"
    assert mention_user_ids(call.kwargs["data"]["body_html"]) == [USER]
    assert "@[" not in call.kwargs["data"]["body_html"]
    # Read back the way it was written.
    assert result["body_html"] == f"<p>@[{USER}] done</p>"


def test_edit_renders_mentions_too(registered, spy):
    run(registered, action="edit", **C, message_id="m-1", body_html=f"<p>@[{USER}]</p>")
    call = spy.recorder.only()
    assert call.method == "chat.patch"
    assert mention_user_ids(call.kwargs["data"]["body_html"]) == [USER] and "@[" not in call.kwargs["data"]["body_html"]


def test_messages_read_back_with_mention_tokens(registered, spy):
    spy.returns["chat.get"] = {"results": [{"id": "m-1", "body_html": f"<p>{ELEMENT}</p>"}], "has_more": False}
    result = run(registered, action="list", **C)
    assert result == {"results": [{"id": "m-1", "body_html": f"<p>@[{USER}]</p>"}], "has_more": False}


def test_search_sends_its_filters_and_reads_back_tokens(registered, spy):
    spy.returns["chat.get"] = {
        "results": [{"message": {"id": "m-1", "body_html": f"<p>{ELEMENT}</p>"}, "channel": {"id": "c-1"}}],
        "has_more": True,
    }
    result = run(registered, action="search", query="deploy", channel_id="c-1", sender_id="u-1", before="m-0", limit=5)
    assert spy.recorder.only().kwargs["params"] == {
        "q": "deploy",
        "channel": "c-1",
        "sender": "u-1",
        "before": "m-0",
        "limit": 5,
    }
    assert result["results"][0]["message"]["body_html"] == f"<p>@[{USER}]</p>"


@pytest.mark.parametrize(
    "args",
    [
        {"action": "get_channel"},
        {"action": "create_channel"},
        {"action": "send", **C},
        {"action": "send", "body_html": "<p>x</p>"},
        {"action": "edit", **C, "message_id": "m-1"},
        {"action": "get", **C},
        {"action": "mark_read", **C},
        {"action": "add_members", **C},
        {"action": "remove_member", **C},
        {"action": "set_role", **C, "user_id": "u-1"},
        {"action": "set_role", **C, "role": "admin"},
        {"action": "open_dm"},
        {"action": "search"},
    ],
)
def test_missing_arguments_are_refused_before_any_request(registered, spy, args):
    assert run(registered, **args).startswith("Error:")
    assert not spy.recorder.calls


def test_an_unknown_kind_is_refused(registered, spy):
    assert run(registered, action="create_channel", name="x", kind="dm").startswith("Error: kind must be one of")
    assert not spy.recorder.calls


def test_an_unknown_role_is_refused(registered, spy):
    result = run(registered, action="set_role", **C, user_id="u-1", role="owner")
    assert result.startswith("Error: role must be one of: admin, member")
    assert not spy.recorder.calls


@pytest.mark.parametrize(
    ("status", "body", "expected"),
    [
        (403, {"error": "Join the channel first."}, "Error: Join the channel first."),
        (404, {"error": "Channel not found."}, "Error: Channel not found."),
        (409, {"error": "The channel is archived."}, "Error: The channel is archived."),
        (
            403,
            {"error": "An agent session cannot use Nexus Messages.", "code": "AGENT_SESSION_NOT_ALLOWED"},
            "Error: An agent session cannot use Nexus Messages. (AGENT_SESSION_NOT_ALLOWED)",
        ),
        (
            429,
            {"error": "Too many requests. Wait a moment and try again.", "retry_after": 12},
            "Error: Too many requests. Wait a moment and try again. Retry after 12s.",
        ),
        (400, {"body_html": ["A message can't be empty."]}, "Error: {'body_html': [\"A message can't be empty.\"]}"),
    ],
)
def test_refusals_read_as_the_api_reason(registered, spy, status, body, expected):
    spy.returns["chat.post"] = HttpError(f"HTTP {status}", status, body)
    assert run(registered, action="send", **C, body_html="<p>x</p>") == expected


def test_a_server_error_is_not_swallowed(registered, spy):
    spy.returns["chat.get"] = HttpError("HTTP 500", 500, {"error": "boom"})
    with pytest.raises(HttpError):
        run(registered, action="list", **C)
