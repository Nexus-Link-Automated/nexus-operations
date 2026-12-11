"""workspace search and ask: what reaches the API, and what an agent gets back."""

from __future__ import annotations

from plane.errors.errors import HttpError

RESULT = {
    "type": "work_item",
    "id": "i1",
    "title": "Login breaks",
    "snippet": [{"text": "the ", "match": False}, {"text": "login", "match": True}, {"text": " page", "match": False}],
    "matched_in": "description",
    "project": {"id": "p1", "identifier": "APP", "name": "App"},
    "work_item": {"identifier": "APP-7", "state": {"name": "Todo"}},
    "url": "/acme/browse/APP-7/",
    "web_url": "https://plane.example.com/acme/browse/APP-7/",
}


def test_search_sends_only_what_was_given(registered, spy):
    spy.returns["workspace_search.search"] = {"results": [RESULT], "next_cursor": "20", "mode": "fulltext"}
    out = registered["workspace"].fn(action="search", query="login", types="workitem,page", include_archived=True)
    call = spy.recorder.only()
    assert call.method == "workspace_search.search"
    assert call.kwargs["workspace_slug"] == "acme"
    assert call.kwargs["params"] == {"q": "login", "type": "work_item,page", "include_archived": "true"}
    assert out["next_cursor"] == "20" and out["mode"] == "fulltext"
    assert out["results"] == [
        {
            "type": "workitem",
            "id": "i1",
            "title": "Login breaks",
            "snippet": "the **login** page",
            "matched_in": "description",
            "url": "https://plane.example.com/acme/browse/APP-7/",
            "project": "APP",
            "identifier": "APP-7",
            "state": "Todo",
        }
    ]


def test_search_filters_and_paging(registered, spy):
    spy.returns["workspace_search.search"] = {"results": []}
    registered["workspace"].fn(
        action="search",
        query="x y",
        project_id="p1",
        state_group="started",
        since="2026-01-01",
        until="2026-02-01",
        cursor="40",
        limit=5,
    )
    assert spy.recorder.only().kwargs["params"] == {
        "q": "x y",
        "project": "p1",
        "state_group": "started",
        "since": "2026-01-01",
        "until": "2026-02-01",
        "cursor": "40",
        "limit": 5,
    }


def test_message_results_name_their_channel(registered, spy):
    message = {
        "type": "message",
        "id": "m1",
        "title": "general",
        "snippet": [],
        "url": "/acme/messages/c1?message=m1",
        "web_url": None,
        "project": None,
        "message": {"channel_name": "general"},
    }
    spy.returns["workspace_search.search"] = {"results": [message]}
    out = registered["workspace"].fn(action="search", query="hello")
    assert out["results"][0]["channel"] == "general"
    assert out["results"][0]["url"] == "/acme/messages/c1?message=m1"


def test_search_and_ask_need_a_query(registered, spy):
    for action in ("search", "ask"):
        assert registered["workspace"].fn(action=action).startswith("Error:")
    assert not spy.recorder.calls


def test_ask_returns_the_answer_and_its_citations(registered, spy):
    citation = {"n": 1, "type": "page", "id": "pg1", "title": "Runbook", "url": "/acme/projects/p/pages/pg1"}
    spy.returns["workspace_search.ask"] = {"answer": "Restart it [1].", "citations": [citation], "sources": [citation]}
    out = registered["workspace"].fn(action="ask", query="how do I restart it?", types="page")
    call = spy.recorder.only()
    assert call.method == "workspace_search.ask"
    assert call.kwargs["data"] == {"question": "how do I restart it?", "type": "page"}
    assert out == {"answer": "Restart it [1].", "citations": [citation]}


def test_refusals_are_explained(registered, spy):
    spy.returns["workspace_search.ask"] = HttpError(
        "conflict", 409, {"error": "Ask needs an AI provider.", "code": "ASK_NOT_CONFIGURED"}
    )
    out = registered["workspace"].fn(action="ask", query="anything?")
    assert out == "Error: Ask needs an AI provider. (ASK_NOT_CONFIGURED)"
    spy.returns["workspace_search.search"] = HttpError(
        "slow down", 429, {"error": "Too many requests.", "code": "RATE_LIMITED"}
    )
    assert registered["workspace"].fn(action="search", query="x").startswith("Error: Too many requests.")


def test_search_is_marked_a_read(resource_modules):
    workspace = next(mod for mod in resource_modules if mod.NAME == "workspace")
    actions = {action.name: action for action in workspace.ACTIONS}
    assert actions["search"].read and not actions["ask"].destructive
