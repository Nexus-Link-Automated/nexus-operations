"""Exercise every action of every MCP tool against a live Nexus Operations instance.

Runs one realistic scenario through the MCP server itself (not the SDK), so it
checks the whole chain: tool argument handling -> plane-sdk -> /api/v1 -> back.
It creates a throwaway project "E2E <random>" plus workspace-level records
(customers, releases, ...) and deletes them again at the end.

    MCP_URL=http://localhost:8211/mcp PLANE_PAT=plane_api_... PLANE_WORKSPACE=acme \
        python e2e/all_tools.py

Or run e2e/run.sh, which builds a throwaway instance from this repo and runs this against it.

Run it against a test instance. It writes to the workspace it is given.
Exit status is non-zero if any action failed; every action is listed either way.
"""

from __future__ import annotations

import asyncio
import json
import os
import random
import string
import sys
import urllib.request
from datetime import date, datetime, timedelta, timezone
from typing import Any

from fastmcp import Client
from fastmcp.client.transports import StreamableHttpTransport

TODAY = date.today()
SUFFIX = "".join(random.choices(string.ascii_uppercase, k=3))

V: dict[str, Any] = {}  # ids saved by earlier steps, referenced as "$name"
RESULTS: list[tuple[str, str, str]] = []  # (tool.action, PASS|FAIL|EXPECTED, detail)


def _resolve(value: Any) -> Any:
    if isinstance(value, str) and value.startswith("$"):
        return V[value[1:]]
    if isinstance(value, list):
        return [_resolve(v) for v in value]
    if isinstance(value, dict):
        return {k: _resolve(v) for k, v in value.items()}
    return value


def _payload(result: Any) -> Any:
    if result.structured_content is not None:
        data = result.structured_content
        return data.get("result", data) if isinstance(data, dict) and set(data) == {"result"} else data
    text = "".join(getattr(c, "text", "") for c in result.content)
    try:
        return json.loads(text)
    except (ValueError, TypeError):
        return text


def _failed(result: Any, data: Any) -> str | None:
    if result.is_error:
        return str(data)[:400]
    if isinstance(data, str) and data.startswith("Error"):
        return data[:400]
    if isinstance(data, dict) and "error" in data and "id" not in data:
        return json.dumps(data)[:400]
    return None


def same(got: Any, want: Any, what: str) -> str | None:
    return None if got == want else f"{what}: expected {want!r}, got {got!r}"


def first(data: Any, key: str = "id") -> Any:
    """The first row's `key` from a list or paginated response."""
    rows = data.get("results", data) if isinstance(data, dict) else data
    return rows[0][key]


def rows(data: Any) -> list:
    return data.get("results", data) if isinstance(data, dict) else data


async def step(
    client: Client,
    tool: str,
    args: dict,
    save: dict | None = None,
    expect_error: str = "",
    check: Any = None,
    label: str = "",
) -> Any:
    """Run one action. `check(data)` reads the result back: it returns or raises
    something truthy-wrong (a message, or an AssertionError) when the call
    succeeded but did not do what it said."""
    action = args.get("action", "read")
    name = f"{tool}.{action}" + (f"[{label}]" if label else "")
    try:
        result = await client.call_tool(tool, _resolve(args), raise_on_error=False)
        data = _payload(result)
        problem = _failed(result, data)
    except Exception as exc:  # a transport or validation failure is a failed action too
        data, problem = None, f"{type(exc).__name__}: {exc}"[:400]
    if expect_error:
        ok = problem is not None and expect_error.lower() in problem.lower()
        RESULTS.append((name, "EXPECTED" if ok else "FAIL", problem or f"expected refusal containing {expect_error!r}"))
        return data
    if problem:
        RESULTS.append((name, "FAIL", problem))
        return data
    try:
        for var, getter in (save or {}).items():
            V[var] = getter(data) if callable(getter) else data[getter]
    except Exception as exc:
        RESULTS.append((name, "FAIL", f"could not read {list(save)} from {str(data)[:300]}: {exc!r}"))
        return data
    if check is not None:
        try:
            wrong = check(data)
        except Exception as exc:  # an assert in the check
            wrong = f"{type(exc).__name__}: {exc}"
        if wrong:
            RESULTS.append((name, "FAIL", f"succeeded but wrong: {wrong} -- got {str(data)[:300]}"))
            return data
    RESULTS.append((name, "PASS", ""))
    return data


async def join_machine(code: str) -> None:
    """What the machine service does with a join code: trade it for the machine's key at the public API."""
    base = os.environ.get("PLANE_INTERNAL_BASE_URL") or os.environ.get("PLANE_BASE_URL", "http://localhost:8000")
    body = json.dumps({"code": code, "hostname": f"e2e-{SUFFIX.lower()}", "os": "linux", "version": "e2e"}).encode()
    request = urllib.request.Request(
        f"{base.rstrip('/')}/api/v1/coding-machines/join/", body, {"Content-Type": "application/json"}, method="POST"
    )
    try:
        with await asyncio.to_thread(urllib.request.urlopen, request, timeout=30) as response:
            data = json.loads(response.read())
        problem = same((data["state"], data["key"][:4]), ("awaiting_approval", "nxm_"), "joined machine")
    except Exception as exc:  # an HTTP error or an unreadable answer
        problem = f"{type(exc).__name__}: {exc}"[:400]
    RESULTS.append(("machine service.join", "FAIL" if problem else "PASS", problem or ""))


def one_page(data: Any) -> str | None:
    """per_page=1 must return a page of at most one row with a cursor to the next."""
    if not isinstance(data, dict) or "results" not in data:
        return "not paginated: cursor and per_page are ignored"
    if len(data["results"]) > 1:
        return f"per_page=1 returned {len(data['results'])} rows"
    return None


async def scenario(c: Client) -> None:
    s = lambda tool, args, save=None, **kw: step(c, tool, args, save, **kw)  # noqa: E731
    P = "$project"

    async def paged(tool: str, args: dict) -> None:
        await s(tool, {**args, "per_page": 1}, check=one_page, label="per_page=1")

    # Identity and workspace
    await s("member", {"action": "me"}, {"me": "id"})
    await s("workspace", {"action": "retrieve"})
    await s("workspace", {"action": "get_features"})
    await s("workspace", {"action": "update_features", "customers": True, "initiatives": True})
    await s("get_pql_reference", {})

    # Project
    await s("project", {"action": "create", "name": f"E2E {SUFFIX}", "identifier": f"E2E{SUFFIX}"}, {"project": "id"})
    await s("project", {"action": "list"})
    await paged("project", {"action": "list"})
    await s("project", {"action": "retrieve", "project_id": P})
    await s("project", {"action": "update", "project_id": P, "description": "end-to-end run"})
    await s("project", {"action": "update", "project_id": P, "archive_in": 3})
    await s("project", {"action": "update", "project_id": P, "archive_in": 0}, label="archive_in=0")
    await s(
        "project",
        {"action": "retrieve", "project_id": P},
        check=lambda d: same(d["archive_in"], 0, "archive_in"),
        label="archive_in read back",
    )
    await s("project", {"action": "get_features", "project_id": P})
    await s(
        "project",
        {"action": "update_features", "project_id": P, "cycles": True, "modules": True, "intakes": True, "pages": True},
    )

    # Members and roles
    await s(
        "member",
        {"action": "list_workspace"},
        {"teammate": lambda d: next(m["id"] for m in d.get("results", d) if m["id"] != V["me"])},
    )
    await s(
        "member",
        {"action": "list_workspace", "email": "TEAMMATE@example"},
        check=lambda d: same([m["id"] for m in rows(d)], [V["teammate"]], "email filter"),
        label="email",
    )
    await s(
        "member",
        {"action": "list_workspace", "role_slug": "admin"},
        check=lambda d: same([m["id"] for m in rows(d)], [V["me"]], "role_slug filter"),
        label="role_slug",
    )
    await paged("member", {"action": "list_workspace"})
    await s("member", {"action": "list_project", "project_id": P})
    await s("member", {"action": "list_roles"}, {"role": first})
    await s("member", {"action": "retrieve_role", "role_id": "$role"})
    await paged("member", {"action": "list_roles"})

    # States and labels
    await s("state", {"action": "list", "project_id": P}, {"state_any": first})
    await paged("state", {"action": "list", "project_id": P})
    await s("state", {"action": "list"}, expect_error="per project")
    await s(
        "state",
        {"action": "create", "project_id": P, "name": "Review", "color": "#EF4444", "group": "started"},
        {"state": "id"},
    )
    await s("state", {"action": "retrieve", "project_id": P, "state_id": "$state"})
    await s("state", {"action": "update", "project_id": P, "state_id": "$state", "name": "In review"})
    await s(
        "state",
        {"action": "list", "project_id": P},
        {"done_state": lambda d: next(r["id"] for r in d.get("results", d) if r["group"] == "completed")},
    )
    await s("label", {"action": "create", "project_id": P, "name": "vip", "color": "#22C55E"}, {"label": "id"})
    await s("label", {"action": "list", "project_id": P})
    await paged("label", {"action": "list", "project_id": P})
    await s("label", {"action": "retrieve", "project_id": P, "label_id": "$label"})
    await s("label", {"action": "update", "project_id": P, "label_id": "$label", "description": "very important"})

    # Work items
    await s(
        "workitem",
        {"action": "create", "project_id": P, "name": "Alpha", "priority": "high", "labels": ["$label"]},
        {"w1": "id", "w1_seq": "sequence_id"},
    )
    await s("workitem", {"action": "create", "project_id": P, "name": "Beta", "priority": "low"}, {"w2": "id"})
    await s("workitem", {"action": "retrieve", "project_id": P, "workitem_id": "$w1"})
    V["w1_ident"] = f"E2E{SUFFIX}-{V.get('w1_seq', 1)}"
    await s("workitem", {"action": "retrieve_by_identifier", "workitem_identifier": "$w1_ident"})
    await s("workitem", {"action": "search", "query": "Alpha"})
    await s("workitem", {"action": "search", "query": "Alpha", "project_id": P, "limit": 5})
    await s("workitem", {"action": "list", "project_id": P})
    await s("workitem", {"action": "list", "pql": 'priority = "high"'})
    await s("workitem", {"action": "list", "project_id": P, "pql": 'priority IN ("high", "low") AND title ~ "Al"'})
    await s("workitem", {"action": "list", "pql": "priority === nonsense"}, expect_error="pql")
    await s("workitem", {"action": "count", "project_id": P})
    await s("workitem", {"action": "count", "group_by": "priority"})
    await s("workitem", {"action": "update", "project_id": P, "workitem_id": "$w1", "description_html": "<p>Hi</p>"})
    await s(
        "workitem",
        {"action": "retrieve", "project_id": P, "workitem_id": "$w1"},
        check=lambda d: None if "Hi" in (d.get("description_html") or "") else "description not saved",
        label="read back",
    )
    await paged("workitem", {"action": "list", "project_id": P})
    await s(
        "workitem", {"action": "create", "project_id": P, "name": "Draft", "is_draft": True}, expect_error="is_draft"
    )
    await s("workitem", {"action": "manage_assignee", "project_id": P, "workitem_id": "$w1", "add_user_id": "$me"})
    await s("workitem", {"action": "manage_label", "project_id": P, "workitem_id": "$w1", "remove_label_id": "$label"})

    # Comments, links, activity, attachments
    W = {"project_id": P, "workitem_id": "$w1"}
    await s("workitem_comment", {"action": "create", **W, "comment_html": "<p>first</p>"}, {"comment": "id"})
    await s("workitem_comment", {"action": "list", **W})
    await s("workitem_comment", {"action": "retrieve", **W, "comment_id": "$comment"})
    await s("workitem_comment", {"action": "update", **W, "comment_id": "$comment", "comment_html": "<p>edited</p>"})
    await s("workitem_comment", {"action": "delete", **W, "comment_id": "$comment"})
    V["mention_html"] = f"<p>@[{V.get('me')}] line one\u2028line two</p>\n<p>end</p>"
    await s("workitem_comment", {"action": "create", **W, "comment_html": "$mention_html"}, {"comment2": "id"})
    await s(
        "workitem_comment",
        {"action": "retrieve", **W, "comment_id": "$comment2"},
        check=lambda d: same(d["comment_html"], V["mention_html"], "comment_html round trip"),
        label="mention round trip",
    )
    await paged("workitem_comment", {"action": "list", **W})
    await s(
        "workitem_comment",
        {"action": "create", **W, "comment_html": f"<p>@[{V.get('teammate')}]</p>"},
        expect_error="cannot be mentioned",
    )
    await s(
        "workitem_link", {"action": "create", **W, "url": "https://example.com/spec", "title": "Spec"}, {"link": "id"}
    )
    await s("workitem_link", {"action": "list", **W})
    await paged("workitem_link", {"action": "list", **W})
    await s("workitem_link", {"action": "retrieve", **W, "link_id": "$link"})
    await s("workitem_link", {"action": "update", **W, "link_id": "$link", "title": "Spec v2"})
    await s("workitem_link", {"action": "delete", **W, "link_id": "$link"})
    await s("workitem_activity", {"action": "list", **W}, {"activity": first})
    await paged("workitem_activity", {"action": "list", **W})
    await s("workitem_activity", {"action": "retrieve", **W, "activity_id": "$activity"})
    await s(
        "workitem_attachment",
        {
            "action": "upload_from_url",
            **W,
            "url": "https://www.google.com/images/branding/googlelogo/1x/googlelogo_color_272x92dp.png",
            "name": "logo.png",
        },
    )
    await s("workitem_attachment", {"action": "list", **W}, {"attachment": first})
    await s("workitem_attachment", {"action": "read", **W, "attachment_id": "$attachment"})
    await s("workitem_attachment", {"action": "download_url", **W, "attachment_id": "$attachment"})
    await s("workitem_attachment", {"action": "delete", **W, "attachment_id": "$attachment"})

    # Relations and relation definitions
    await s("workitem_relation", {"action": "create", **W, "workitem_ids": ["$w2"], "relation_type": "blocked_by"})
    await s("workitem_relation", {"action": "list", **W})
    await s("workitem_relation", {"action": "delete", **W, "related_workitem_id": "$w2", "is_dependency": True})
    await s(
        "workitem_relation",
        {
            "action": "create_definition",
            "name": f"Implements {SUFFIX}",
            "outward": "implements",
            "inward": "implemented by",
        },
        {"reldef": "id"},
    )
    await s(
        "workitem_relation",
        {"action": "list_definitions"},
        {
            "relates_to": lambda d: next(
                x["id"] for x in d["custom_definitions"] if x.get("is_built_in") and x["outward"] == "relates_to"
            )
        },
    )
    await s(
        "workitem_relation",
        {
            "action": "create",
            **W,
            "workitem_ids": ["$w2"],
            "relation_definition_id": "$relates_to",
            "relation_definition_label": "relates_to",
        },
        label="relates_to",
    )
    await s(
        "workitem_relation",
        {
            "action": "create",
            **W,
            "workitem_ids": ["$w2"],
            "relation_definition_id": "$reldef",
            "relation_definition_label": "implements",
        },
        label="custom",
    )
    linked = lambda d: {k: [i["id"] for i in v] for k, v in d["custom"].items() if v}  # noqa: E731
    await s(
        "workitem_relation",
        {"action": "list", **W},
        check=lambda d: same(linked(d), {"relates_to": [V["w2"]], "implements": [V["w2"]]}, "relations"),
        label="both",
    )
    await s("workitem_relation", {"action": "delete", **W, "related_workitem_id": "$w2"}, expect_error="more than one")
    await s(
        "workitem_relation",
        {"action": "delete", **W, "related_workitem_id": "$w2", "relation_definition_id": "$reldef"},
        label="by definition",
    )
    await s(
        "workitem_relation",
        {"action": "list", **W},
        check=lambda d: same(linked(d), {"relates_to": [V["w2"]]}, "relations after one delete"),
        label="one removed",
    )
    await s("workitem_relation", {"action": "delete", **W, "related_workitem_id": "$w2"}, label="the last one")
    await s("workitem_relation", {"action": "update_definition", "definition_id": "$reldef", "color": "#0EA5E9"})
    await s("workitem_relation", {"action": "delete_definition", "definition_id": "$reldef"})

    # Work logs
    await s("work_log", {"action": "create", **W, "duration": 30, "description": "pairing"}, {"worklog": "id"})
    await s("work_log", {"action": "list", **W})
    # Unpaged endpoint: per_page is refused rather than silently ignored.
    await s("work_log", {**{"action": "list", **W}, "per_page": 1}, expect_error="per_page")
    await s("work_log", {"action": "update", **W, "work_log_id": "$worklog", "duration": 45})
    await s("project", {"action": "worklog_summary", "project_id": P})
    await s("work_log", {"action": "delete", **W, "work_log_id": "$worklog"})

    # Coding jobs. Nothing dispatches them yet, so a job stays queued until it is cancelled.
    await s(
        "coding_job",
        {"action": "settings_get", "project_id": P},
        check=lambda d: same(d["configured"], False, "configured"),
    )
    await s(
        "coding_job",
        {"action": "start", **W, "job_action": "fix_bug", "agent": "codex"},
        expect_error="CODING_NOT_CONFIGURED",
    )
    await s(
        "coding_job",
        {
            "action": "settings_update",
            "project_id": P,
            "enabled": True,
            "repo_url": "https://github.com/example/app",
            "default_branch": "main",
            "ready_state_id": "$state_any",
        },
        check=lambda d: same((d["configured"], d["columns"]["ready"]["id"]), (True, V["state_any"]), "settings"),
    )
    await s(
        "coding_job",
        {"action": "settings_update", "project_id": P, "ready_state_id": "none"},
        check=lambda d: same(d["ready_state"], None, "ready_state"),
        label="state back to name match",
    )
    await s(
        "coding_job",
        {"action": "start", **W, "job_action": "fix_bug", "agent": "codex"},
        {"job": "id"},
        check=lambda d: same(d["status"], "queued", "status"),
    )
    await s(
        "coding_job", {"action": "start", **W, "job_action": "fix_bug", "agent": "claude"}, expect_error="JOB_ACTIVE"
    )
    await s("coding_job", {"action": "list", **W}, check=lambda d: same(first(d), V["job"], "listed job"))
    await paged("coding_job", {"action": "list", **W})
    await s("coding_job", {"action": "get", **W, "job_id": "$job"})
    await s(
        "coding_job",
        {"action": "events", **W, "job_id": "$job", "after": 0},
        check=lambda d: same((d["results"], d["has_more"]), ([], False), "events of a queued job"),
    )
    await s("coding_job", {"action": "retry", **W, "job_id": "$job"}, expect_error="JOB_NOT_RETRYABLE")
    await s(
        "coding_job",
        {"action": "cancel", **W, "job_id": "$job"},
        check=lambda d: same((d["status"], d["outcome"]), ("cancelled", "job_error"), "cancelled job"),
    )
    await s(
        "coding_job",
        {"action": "retry", **W, "job_id": "$job", "agent": "claude"},
        {"job2": "id"},
        check=lambda d: same((d["retry_of"], d["agent"]), (V["job"], "claude"), "retry"),
    )
    await s("coding_job", {"action": "cancel", **W, "job_id": "$job2"}, label="the retry")
    await s(
        "coding_job",
        {"action": "answer", **W, "job_id": "$job2", "text": "The mobile login."},
        expect_error="NO_OPEN_QUESTION",
    )
    await s(
        "coding_job",
        {"action": "repository", "project_id": P},
        check=lambda d: same((d["provider"], d["repo_url"]), ("github", "https://github.com/example/app"), "repo"),
    )

    # Coding machines. Joining is the machine service's call, not an MCP action: done over HTTP below.
    ids = lambda d: [m["id"] for m in rows(d)]  # noqa: E731
    await s(
        "coding_machine",
        {"action": "add", "name": f"E2E machine {SUFFIX}"},
        {"machine": "id", "join_code": "join_code"},
        check=lambda d: same((d["state"], len(d["join_code"])), ("pending", 19), "new machine"),
    )
    await s(
        "coding_machine",
        {"action": "get", "machine_id": "$machine"},
        check=lambda d: same(d["join_code_expired"], False, "join_code_expired"),
    )
    await s(
        "coding_machine",
        {"action": "rename", "machine_id": "$machine", "name": f"E2E box {SUFFIX}"},
        check=lambda d: same(d["name"], f"E2E box {SUFFIX}", "renamed"),
    )
    await s("coding_machine", {"action": "list"}, check=lambda d: same(V["machine"] in ids(d), True, "listed"))
    await s("coding_machine", {"action": "list_all"}, check=lambda d: same(V["machine"] in ids(d), True, "listed"))
    await s("coding_machine", {"action": "approve", "machine_id": "$machine"}, expect_error="MACHINE_NOT_JOINED")
    start = {"action": "start", **W, "job_action": "fix_bug", "agent": "codex"}
    await s(
        "coding_job", {**start, "machine": "$machine"}, expect_error="MACHINE_NOT_AVAILABLE", label="unapproved machine"
    )
    await join_machine(V["join_code"])
    await s(
        "coding_machine",
        {"action": "approve", "machine_id": "$machine"},
        check=lambda d: same(d["state"], "active", "state"),
    )
    await s(
        "coding_job",
        {**start, "machine": "$machine"},
        {"job3": "id"},
        check=lambda d: same(d["machine"], V["machine"], "machine"),
        label="on a machine",
    )
    await s("coding_job", {"action": "cancel", **W, "job_id": "$job3"}, label="the machine's job")
    await s(
        "coding_job",
        {"action": "retry", **W, "job_id": "$job3"},
        {"job4": "id"},
        check=lambda d: same(d["machine"], V["machine"], "machine kept"),
        label="keeps the machine",
    )
    await s("coding_job", {"action": "cancel", **W, "job_id": "$job4"}, label="the kept-machine retry")
    await s(
        "coding_job",
        {"action": "retry", **W, "job_id": "$job4", "machine": "auto"},
        {"job5": "id"},
        check=lambda d: same(d["machine"], None, "machine"),
        label="machine=auto",
    )
    await s("coding_job", {"action": "cancel", **W, "job_id": "$job5"}, label="the auto retry")
    await s(
        "coding_machine",
        {"action": "revoke", "machine_id": "$machine"},
        check=lambda d: same(d["state"], "revoked", "state"),
    )
    await s(
        "coding_job", {**start, "machine": "$machine"}, expect_error="MACHINE_NOT_AVAILABLE", label="revoked machine"
    )
    await s("coding_machine", {"action": "remove", "machine_id": "$machine"})
    await s("coding_machine", {"action": "get", "machine_id": "$machine"}, expect_error="not found", label="removed")
    # Bot members, and a machine of the bot's that an admin adds.
    await s(
        "bot_member",
        {"action": "create", "name": f"E2E bot {SUFFIX}", "role": "member", "description": "e2e"},
        {"bot": "id"},
        check=lambda d: same((d["role"], bool(d["token"])), (15, True), "new bot"),
    )
    await s("bot_member", {"action": "list"}, check=lambda d: same(V["bot"] in [b["id"] for b in d], True, "listed"))
    await s("bot_member", {"action": "get", "bot_id": "$bot"}, check=lambda d: same(d["is_active"], True, "active"))
    await s(
        "bot_member",
        {"action": "update", "bot_id": "$bot", "description": "e2e, renamed"},
        check=lambda d: same(d["description"], "e2e, renamed", "description"),
    )
    # Messages, with the bot as the other person in the channel and the DM.
    await s("message", {"action": "me"}, check=lambda d: same(d["can_create_channels"], True, "can create"))
    await s("message", {"action": "create_channel", "name": f"e2e-{SUFFIX.lower()}"}, {"channel": "id"})
    C = {"channel_id": "$channel"}
    await s(
        "message",
        {"action": "list_channels", "member": True},
        check=lambda d: same(V["channel"] in [c["id"] for c in d], True, "listed"),
    )
    await s("message", {"action": "get_channel", **C}, check=lambda d: same(d["my_role"], "admin", "role"))
    await s(
        "message",
        {"action": "update_channel", **C, "description": "e2e"},
        check=lambda d: same(d["description"], "e2e", "description"),
    )
    await s("message", {"action": "add_members", **C, "user_ids": ["$bot"]})
    await s("message", {"action": "list_members", **C}, check=lambda d: same(len(d), 2, "members"))
    await s(
        "message",
        {"action": "set_role", **C, "user_id": "$bot", "role": "admin"},
        check=lambda d: same(d["role"], "admin", "role"),
    )
    word = f"zebra{SUFFIX.lower()}"
    await s(
        "message",
        {"action": "send", **C, "body_html": f"<p>{word} @[{V['bot']}]</p>"},
        {"msg": "id"},
        check=lambda d: same(f"@[{V['bot']}]" in d["body_html"], True, "mention"),
    )
    await s("message", {"action": "send", **C, "body_html": "<p>reply</p>", "thread_id": "$msg"}, {"reply": "id"})
    await s("message", {"action": "list", **C}, check=lambda d: same(first(d), V["msg"], "listed"))
    await s(
        "message", {"action": "list", **C, "thread_id": "$msg"}, check=lambda d: same(first(d), V["reply"], "reply")
    )
    await s("message", {"action": "get", **C, "message_id": "$msg"})
    await s("message", {"action": "edit", **C, "message_id": "$reply", "body_html": "<p>edited</p>"})
    await s("message", {"action": "mark_read", **C, "message_id": "$msg"})
    await s("message", {"action": "search", "query": word}, check=lambda d: same(len(d["results"]), 1, "found"))
    await s("message", {"action": "delete", **C, "message_id": "$reply"})
    await s("message", {"action": "remove_member", **C, "user_id": "$bot"})
    await s("message", {"action": "open_dm", "user_ids": ["$bot"]}, check=lambda d: same(d["kind"], "dm", "kind"))
    await s("message", {"action": "leave", **C})
    await s("message", {"action": "join", **C})
    await s("message", {"action": "archive_channel", **C})
    await s("message", {"action": "unarchive_channel", **C})
    await s("message", {"action": "archive_channel", **C}, label="cleanup")
    await s(
        "coding_machine",
        {"action": "add", "name": f"E2E bot box {SUFFIX}", "owner": "$bot"},
        {"bot_machine": "id"},
        check=lambda d: same((d["owner"], d["owner_is_bot"]), (V["bot"], True), "bot machine"),
        label="for a bot",
    )
    await s("coding_machine", {"action": "remove", "machine_id": "$bot_machine"}, label="the bot's machine")
    await s(
        "bot_member",
        {"action": "new_token", "bot_id": "$bot"},
        check=lambda d: same(bool(d["token"]), True, "new token"),
    )
    await s("bot_member", {"action": "remove", "bot_id": "$bot"})
    await s(
        "coding_machine",
        {"action": "audit", "filter": "bot"},
        check=lambda d: same("bot.removed" in [e["action"] for e in d["results"]], True, "audited"),
    )
    await s("coding_job", {"action": "settings_update", "project_id": P, "enabled": False}, label="off again")

    # Automation rules: a manual rule run on the work item, its dry run, run log, switch off and delete.
    await s(
        "automation",
        {"action": "types"},
        check=lambda d: same("schedule" in [t["key"] for t in d["triggers"]], True, "types"),
    )
    await s(
        "automation",
        {"action": "types"},
        check=lambda d: same(
            ("run_agent_task" in [a["key"] for a in d["actions"]], len(d["recipes"])), (True, 3), "agent recipes"
        ),
        label="agent task and recipes",
    )
    await s(
        "automation",
        {
            "action": "create",
            "project_id": P,
            "name": f"E2E rule {SUFFIX}",
            "trigger_type": "manual",
            "actions": '[{"type": "add_comment", "config": {"text": "Seen by {{rule.name}}"}}]',
        },
        {"rule": "id"},
        check=lambda d: same((d["scope"], d["enabled"]), ("project", True), "new rule"),
    )
    await s(
        "automation",
        {
            "action": "create",
            "project_id": P,
            "name": "bad",
            "trigger_type": "manual",
            "actions": '[{"type": "call_webhook", "config": {"url": "http://127.0.0.1/x", "secret": "'
            + "0123456789abcdef"
            + '"}}]',
        },
        expect_error="INVALID_RULE",
        label="internal webhook",
    )
    await s(
        "automation", {"action": "list", "project_id": P}, check=lambda d: same(V["rule"] in ids(d), True, "listed")
    )
    await s(
        "automation",
        {"action": "test", "project_id": P, "rule_id": "$rule", "workitem_id": "$w1"},
        check=lambda d: same(d["would_run"], True, "dry run"),
    )
    await s(
        "automation",
        {
            "action": "test",
            "project_id": P,
            "trigger_type": "manual",
            "actions": '[{"type": "set_priority", "config": {"priority": "high"}}]',
            "workitem_id": "$w1",
        },
        check=lambda d: same(d["would_run"], True, "draft dry run"),
        label="unsaved rule",
    )
    await s("automation", {"action": "run", "project_id": P, "rule_id": "$rule", "workitem_id": "$w1"}, {"run": "id"})
    await s(
        "automation",
        {"action": "runs", "project_id": P, "rule_id": "$rule"},
        check=lambda d: same(V["run"] in ids(d), True, "run logged"),
    )
    await s("automation", {"action": "runs", "project_id": P, "rule_id": "$rule", "run_id": "$run"})
    await s(
        "automation",
        {"action": "disable", "project_id": P, "rule_id": "$rule"},
        check=lambda d: same(d["enabled"], False, "off"),
    )
    await s(
        "automation",
        {"action": "enable", "project_id": P, "rule_id": "$rule"},
        check=lambda d: same(d["enabled"], True, "on"),
    )
    await s(
        "automation", {"action": "update", "project_id": P, "rule_id": "$rule", "name": f"E2E rule {SUFFIX} renamed"}
    )
    await s("automation", {"action": "get", "project_id": P, "rule_id": "$rule"})
    await s("automation", {"action": "delete", "project_id": P, "rule_id": "$rule"})

    # Cycles
    start, end = TODAY.isoformat(), (TODAY + timedelta(days=14)).isoformat()
    later, later_end = (TODAY + timedelta(days=15)).isoformat(), (TODAY + timedelta(days=28)).isoformat()
    cyc = {"project_id": P}
    await s(
        "cycle",
        {"action": "create", **cyc, "name": "Sprint 1", "owned_by": "$me", "start_date": start, "end_date": end},
        {"c1": "id"},
    )
    await s(
        "cycle",
        {"action": "create", **cyc, "name": "Sprint 2", "owned_by": "$me", "start_date": later, "end_date": later_end},
        {"c2": "id"},
    )
    await s("cycle", {"action": "list", **cyc})
    await s("cycle", {"action": "retrieve", **cyc, "cycle_id": "$c1"})
    await s("cycle", {"action": "update", **cyc, "cycle_id": "$c1", "description": "first sprint"})
    await s("cycle", {"action": "manage_workitems", **cyc, "cycle_id": "$c1", "add_ids": "$w1"})
    await s("cycle", {"action": "list_workitems", **cyc, "cycle_id": "$c1"})
    await s("cycle", {"action": "complete", **cyc, "cycle_id": "$c1"})
    await s(
        "cycle",
        {"action": "retrieve", **cyc, "cycle_id": "$c1"},
        check=lambda d: None if datetime.fromisoformat(d["end_date"]) < datetime.now(timezone.utc) else "still running",
        label="completed",
    )
    await paged("cycle", {"action": "list", **cyc})
    await s("cycle", {"action": "transfer_workitems", **cyc, "cycle_id": "$c1", "new_cycle_id": "$c2"})
    await s("cycle", {"action": "archive", **cyc, "cycle_id": "$c1"})
    await s("cycle", {"action": "unarchive", **cyc, "cycle_id": "$c1"})
    await s("cycle", {"action": "delete", **cyc, "cycle_id": "$c2"})

    # Modules
    await s("module", {"action": "create", "project_id": P, "name": "Onboarding"}, {"module": "id"})
    await s("module", {"action": "list", "project_id": P})
    await paged("module", {"action": "list", "project_id": P})
    await s("module", {"action": "retrieve", "project_id": P, "module_id": "$module"})
    await s("module", {"action": "update", "project_id": P, "module_id": "$module", "status": "in-progress"})
    await s("module", {"action": "manage_workitems", "project_id": P, "module_id": "$module", "add_ids": "$w1"})
    await s("module", {"action": "list_workitems", "project_id": P, "module_id": "$module"})
    await s("module", {"action": "update", "project_id": P, "module_id": "$module", "status": "completed"})
    await s("module", {"action": "archive", "project_id": P, "module_id": "$module"})
    await s("module", {"action": "unarchive", "project_id": P, "module_id": "$module"})
    await s("module", {"action": "delete", "project_id": P, "module_id": "$module"})

    # Intake
    await s(
        "intake",
        {"action": "create", "project_id": P, "name": "Customer asks for SSO"},
        {"intake": lambda d: d.get("issue") or d.get("issue_detail", {}).get("id") or d["id"]},
    )
    await s("intake", {"action": "list", "project_id": P})
    await s("intake", {"action": "retrieve", "project_id": P, "workitem_id": "$intake"})
    await s("intake", {"action": "update", "project_id": P, "workitem_id": "$intake", "status": 1})
    await s(
        "intake",
        {"action": "create", "project_id": P, "name": "Spam"},
        {"intake2": lambda d: d.get("issue") or d["id"]},
    )
    await paged("intake", {"action": "list", "project_id": P})
    await s("intake", {"action": "delete", "project_id": P, "workitem_id": "$intake2"})

    # Estimates
    await s(
        "project_estimate", {"action": "create", "project_id": P, "name": "Points", "type": "points"}, {"est": "id"}
    )
    await s("project_estimate", {"action": "retrieve", "project_id": P})
    await s("project_estimate", {"action": "update", "project_id": P, "description": "story points"})
    await s(
        "project_estimate",
        {"action": "retrieve", "project_id": P},
        check=lambda d: same(d["description"], "story points", "description"),
        label="read back",
    )
    await s("project_estimate", {"action": "update", "project_id": P, "external_id": "x"}, expect_error="external_id")
    await s(
        "project_estimate",
        {
            "action": "create_points",
            "project_id": P,
            "estimate_id": "$est",
            "points": '[{"value": "1", "key": 1}, {"value": "3", "key": 2}]',
        },
    )
    await s("project_estimate", {"action": "list_points", "project_id": P, "estimate_id": "$est"}, {"point": first})
    await s(
        "project_estimate",
        {"action": "update_point", "project_id": P, "estimate_id": "$est", "estimate_point_id": "$point", "value": "2"},
    )
    await s("project_estimate", {"action": "link", "project_id": P, "estimate_id": "$est"})
    await s(
        "project_estimate",
        {"action": "delete_point", "project_id": P, "estimate_id": "$est", "estimate_point_id": "$point"},
    )

    # Work item types and custom properties
    await s("workitem_type", {"action": "create", "name": f"Epic {SUFFIX}", "description": "big"}, {"wtype": "id"})
    await s("workitem_type", {"action": "list"})
    # Unpaged endpoint: per_page is refused rather than silently ignored.
    await s("workitem_type", {**{"action": "list"}, "per_page": 1}, expect_error="per_page")
    await s("workitem_type", {"action": "import_to_project", "project_id": P, "workitem_type_ids": "$wtype"})
    await s("workitem_type", {"action": "list", "project_id": P})
    await s("workitem_type", {"action": "resolve", "project_id": P, "name": f"Epic {SUFFIX}"})
    await s("workitem_type", {"action": "retrieve", "workitem_type_id": "$wtype"})
    await s("workitem_type", {"action": "update", "workitem_type_id": "$wtype", "description": "bigger"})
    await s("workitem", {"action": "update", "project_id": P, "workitem_id": "$w1", "type_id": "$wtype"})
    await s(
        "workitem_property",
        {
            "action": "create",
            "display_name": f"Tier {SUFFIX}",
            "property_type": "OPTION",
            "workitem_type_id": "$wtype",
            "options": '[{"name": "Gold", "color": "#EAB308"}]',
        },
        {"prop": "id"},
    )
    await s("workitem_property", {"action": "list", "workitem_type_id": "$wtype"})
    # Unpaged endpoint: per_page is refused rather than silently ignored.
    await s("workitem_property", {**{"action": "list"}, "per_page": 1}, expect_error="per_page")
    TYPED = {"workitem_property_id": "$prop", "project_id": P, "workitem_type_id": "$wtype"}
    await s("workitem_property", {"action": "retrieve", **TYPED}, label="type-scoped")
    # Reaches Plane now (it raised TypeError before) and gets governance's answer:
    # a workspace-owned property is edited in the catalogue, not through a project.
    await s(
        "workitem_property",
        {"action": "update", **TYPED, "description": "tier"},
        expect_error="workspace owns",
        label="type-scoped",
    )
    await s("workitem_property", {"action": "retrieve", "workitem_property_id": "$prop", "workitem_type_id": "$wtype"})
    await s(
        "workitem_property",
        {
            "action": "update",
            "workitem_property_id": "$prop",
            "workitem_type_id": "$wtype",
            "description": "account tier",
        },
    )
    await s(
        "workitem_property", {"action": "manage_type_properties", "workitem_type_id": "$wtype", "attach_ids": "$prop"}
    )
    await s(
        "workitem_property", {"action": "create_option", "property_id": "$prop", "name": "Silver"}, {"option": "id"}
    )
    await s("workitem_property", {"action": "list_options", "property_id": "$prop"})
    await s("workitem_property", {"action": "retrieve_option", "property_id": "$prop", "option_id": "$option"})
    await s(
        "workitem_property",
        {"action": "update_option", "property_id": "$prop", "option_id": "$option", "color": "#9CA3AF"},
    )
    await s("workitem_property", {"action": "set_value", **W, "property_id": "$prop", "value": "$option"})
    await s("workitem_property", {"action": "get_value", **W, "property_id": "$prop"})
    await s("workitem_property", {"action": "list_values", **W})
    V["cf_pql"] = f'cf["{V.get("prop")}"] = "{V.get("option")}"'
    await s("workitem", {"action": "list", "project_id": P, "pql": "$cf_pql"})
    await s("workitem_property", {"action": "delete_value", **W, "property_id": "$prop"})
    await s("workitem_property", {"action": "delete_option", "property_id": "$prop", "option_id": "$option"})
    await s(
        "workitem_property", {"action": "manage_type_properties", "workitem_type_id": "$wtype", "detach_ids": "$prop"}
    )
    await s("workitem_property", {"action": "delete", "workitem_property_id": "$prop", "workitem_type_id": "$wtype"})

    # Templates
    await s(
        "template",
        {"action": "create", "kind": "workitem", "name": "Bug", "template_data": '{"name": "Bug", "priority": "high"}'},
        {"template": "id"},
    )
    await s("template", {"action": "list", "kind": "workitem"})
    await s("template", {"action": "update", "kind": "workitem", "template_id": "$template", "name": "Bug report"})
    await s("template", {"action": "delete", "kind": "workitem", "template_id": "$template"})
    for kind, scope in (("page", {}), ("project", {}), ("page", {"project_id": P})):
        where = f"{kind}{' in project' if scope else ''}"
        await s(
            "template",
            {"action": "create", "kind": kind, **scope, "name": f"T {where}", "template_data": '{"a": 1}'},
            {"tpl": "id"},
            label=where,
        )
        await s(
            "template",
            {"action": "list", "kind": kind, **scope},
            check=lambda d: None if V["tpl"] in [t["id"] for t in rows(d)] else "created template not listed",
            label=where,
        )
        await s(
            "template",
            {"action": "update", "kind": kind, **scope, "template_id": "$tpl", "template_data": '{"b": 2}'},
            check=lambda d: same(d["template_data"], {"a": 1, "b": 2}, "merged template_data"),
            label=where,
        )
        await s("template", {"action": "delete", "kind": kind, **scope, "template_id": "$tpl"}, label=where)
    await s("template", {"action": "list", "kind": "project", "project_id": P}, expect_error="workspace")

    # Customers
    await s(
        "customer_property",
        {
            "action": "create",
            "display_name": f"Plan {SUFFIX}",
            "property_type": "TEXT",
            "display_format": "single-line",
        },
        {"cprop": "id"},
    )
    await s("customer_property", {"action": "list"})
    await paged("customer_property", {"action": "list"})
    await s(
        "customer_property",
        {"action": "create", "display_name": "Bad", "property_type": "OPTION", "options": '[{"name": "A",]'},
        expect_error="options",
    )
    await s("customer_property", {"action": "update", "property_id": "$cprop", "is_multi": True}, label="is_multi")
    await s(
        "customer_property",
        {"action": "retrieve", "property_id": "$cprop"},
        check=lambda d: same(d["is_multi"], True, "is_multi"),
        label="is_multi read back",
    )
    await s("customer_property", {"action": "retrieve", "property_id": "$cprop"})
    await s("customer_property", {"action": "update", "property_id": "$cprop", "description": "billing plan"})
    await s(
        "customer",
        {"action": "create", "name": f"Acme {SUFFIX}", "email": "ops@acme.example", "domain": "acme.example"},
        {"customer": "id"},
    )
    await s("customer", {"action": "list"})
    await s("customer", {"action": "retrieve", "customer_id": "$customer"})
    await s("customer", {"action": "update", "customer_id": "$customer", "employees": 120})
    await s("customer", {"action": "update", "customer_id": "$customer", "employees": 0}, label="employees=0")
    await s(
        "customer",
        {"action": "retrieve", "customer_id": "$customer"},
        check=lambda d: same(d["employees"], 0, "employees"),
        label="employees read back",
    )
    await paged("customer", {"action": "list"})
    await s("customer_property", {"action": "get_values", "customer_id": "$customer"})
    V["cvalues"] = json.dumps({V.get("cprop"): ["Enterprise"]})
    await s("customer_property", {"action": "set_values", "customer_id": "$customer", "values": "$cvalues"})
    await s("customer_property", {"action": "get_values", "customer_id": "$customer", "property_id": "$cprop"})
    await s("customer", {"action": "manage_workitems", "customer_id": "$customer", "link_ids": "$w1"})
    await s("customer", {"action": "list_workitems", "customer_id": "$customer"})
    # SLA policies: made before the request, so the request gets a timer.
    sla_policy = {
        "name": f"E2E SLA {SUFFIX}",
        "first_response_minutes": 60,
        "resolution_minutes": 480,
        "use_business_hours": True,
        "timezone": "Europe/Berlin",
        "business_hours": [{"weekday": day, "start": "09:00", "end": "17:00"} for day in range(5)],
        "holidays": ["2026-12-25"],
        "pause_states": [{"name": "Waiting on customer"}],
    }
    await s(
        "sla",
        {"action": "create_policy", "policy": json.dumps(sla_policy)},
        {"slap": "id"},
        check=lambda d: same((d["version"], d["warning_percent"]), (1, 80), "new policy"),
    )
    await s(
        "sla",
        {
            "action": "create_policy",
            "policy": json.dumps({"name": "bad", "first_response_minutes": 60, "timezone": "Mars"}),
        },
        expect_error="INVALID_SLA_POLICY",
        label="bad time zone",
    )
    await s("sla", {"action": "policies"}, check=lambda d: same(V["slap"] in [p["id"] for p in d], True, "listed"))
    await s("sla", {"action": "get_policy", "policy_id": "$slap"})
    await s(
        "sla",
        {"action": "update_policy", "policy_id": "$slap", "policy": '{"warning_percent": 70}'},
        check=lambda d: same((d["warning_percent"], d["version"]), (70, 2), "changed"),
    )
    V["slap_order"] = json.dumps([V.get("slap")])
    await s("sla", {"action": "reorder", "policy_ids": "$slap_order"})
    await s(
        "customer_request",
        {"action": "create", "customer_id": "$customer", "name": "SSO", "workitem_ids": "$w2"},
        {"creq": "id"},
    )
    await s("sla", {"action": "timers", "customer_request_id": "$creq"})
    await s("sla", {"action": "item_timers", "project_id": P, "workitem_id": "$w2"})
    await s("sla", {"action": "report"}, check=lambda d: same("open_by_status" in d, True, "report"))
    await s(
        "sla",
        {"action": "timer", "timer_id": "00000000-0000-0000-0000-000000000000"},
        expect_error="not found",
        label="unknown timer",
    )
    await s("customer_request", {"action": "list", "customer_id": "$customer"})
    await s("customer_request", {"action": "retrieve", "customer_id": "$customer", "request_id": "$creq"})
    await s(
        "customer_request",
        {"action": "update", "customer_id": "$customer", "request_id": "$creq", "link": "https://x.example"},
    )
    await s("customer_request", {"action": "delete", "customer_id": "$customer", "request_id": "$creq"})
    await s("sla", {"action": "delete_policy", "policy_id": "$slap"})
    await s("customer", {"action": "manage_workitems", "customer_id": "$customer", "unlink_ids": "$w1"})
    await s("customer", {"action": "delete", "customer_id": "$customer"})
    await s("customer_property", {"action": "delete", "property_id": "$cprop"})

    # Releases
    await s("release_tag", {"action": "create", "version": f"v1.0.{random.randint(0, 999)}"}, {"tag": "id"})
    await s("release_tag", {"action": "list"})
    await paged("release_tag", {"action": "list"})
    await s("release_tag", {"action": "retrieve", "tag_id": "$tag"})
    await s("release_tag", {"action": "update", "tag_id": "$tag", "description": "first"})
    await s(
        "release",
        {"action": "create", "name": f"Launch {SUFFIX}", "tag_id": "$tag", "status": "unreleased"},
        {"release": "id"},
    )
    await s("release", {"action": "list"})
    await paged("release", {"action": "list"})
    await s("release", {"action": "retrieve", "release_id": "$release"})
    await s("release", {"action": "update", "release_id": "$release", "target_date": end})
    await s("release", {"action": "get_changelog", "release_id": "$release"})
    await s("release", {"action": "update_changelog", "release_id": "$release", "description_html": "<p>notes</p>"})
    await s("release", {"action": "manage_workitems", "release_id": "$release", "add_ids": "$w1"})
    await s("release", {"action": "list_workitems", "release_id": "$release"})
    await s("release_label", {"action": "create", "name": f"major-{SUFFIX}", "color": "#F97316"}, {"rlabel": "id"})
    await s("release_label", {"action": "list"})
    await paged("release_label", {"action": "list"})
    await s("release_label", {"action": "update", "label_id": "$rlabel", "name": f"breaking-{SUFFIX}"})
    await s("release_label", {"action": "attach", "release_id": "$release", "label_ids": "$rlabel"})
    await s("release_label", {"action": "list", "release_id": "$release"})
    await s("release_label", {"action": "detach", "release_id": "$release", "label_ids": "$rlabel"})
    await s("release_label", {"action": "delete", "label_id": "$rlabel"})
    await s("release", {"action": "manage_workitems", "release_id": "$release", "remove_ids": "$w1"})
    await s("release", {"action": "delete", "release_id": "$release"})
    await s("release_tag", {"action": "delete", "tag_id": "$tag"})

    # Milestones
    await s(
        "milestone", {"action": "create", "project_id": P, "title": "Beta", "target_date": end}, {"milestone": "id"}
    )
    await s("milestone", {"action": "list", "project_id": P})
    await paged("milestone", {"action": "list", "project_id": P})
    await s("milestone", {"action": "retrieve", "project_id": P, "milestone_id": "$milestone"})
    await s("milestone", {"action": "update", "project_id": P, "milestone_id": "$milestone", "title": "Public beta"})
    await s(
        "milestone", {"action": "manage_workitems", "project_id": P, "milestone_id": "$milestone", "add_ids": "$w1"}
    )
    await s("milestone", {"action": "list_workitems", "project_id": P, "milestone_id": "$milestone"})
    await s("milestone", {"action": "delete", "project_id": P, "milestone_id": "$milestone"})

    # Initiatives
    await s("initiative", {"action": "create", "name": f"Grow {SUFFIX}", "lead": "$me"}, {"initiative": "id"})
    await s("initiative", {"action": "list"})
    await s("initiative", {"action": "retrieve", "initiative_id": "$initiative"})
    await s("initiative", {"action": "update", "initiative_id": "$initiative", "end_date": later_end})
    await s("initiative", {"action": "add_projects", "initiative_id": "$initiative", "project_ids": P})
    await s("initiative", {"action": "list_projects", "initiative_id": "$initiative"})
    await s("initiative", {"action": "manage_workitems", "initiative_id": "$initiative", "add_ids": "$w1"})
    await s("initiative", {"action": "list_workitems", "initiative_id": "$initiative"})
    await s("initiative", {"action": "remove_projects", "initiative_id": "$initiative", "project_ids": P})
    await s("initiative", {"action": "delete", "initiative_id": "$initiative"})

    # Pages and collections
    await s(
        "page",
        {"action": "create", "project_id": P, "name": "Runbook", "description_html": "<p>Step one</p>"},
        {"page": "id"},
    )
    await s("page", {"action": "list", "project_id": P})
    await paged("page", {"action": "list", "project_id": P})
    await s("page", {"action": "retrieve", "project_id": P, "page_id": "$page"})
    await s("page", {"action": "update", "project_id": P, "page_id": "$page", "description_html": "<p>Step two</p>"})
    await s("page", {"action": "attach_to_workitem", **W, "page_id": "$page"}, {"wipage": "id"})
    await s("page", {"action": "list_workitem_pages", **W})
    await s("page", {"action": "detach_from_workitem", **W, "workitem_page_id": "$wipage"})
    await s("page", {"action": "create", "name": "Handbook", "description_html": "<p>Welcome</p>"}, {"wpage": "id"})
    await s("page", {"action": "list"})
    await s("collection", {"action": "create", "name": f"Docs {SUFFIX}"}, {"collection": "id"})
    await s("collection", {"action": "list"})
    await s("collection", {"action": "retrieve", "collection_id": "$collection"})
    await s("collection", {"action": "update", "collection_id": "$collection", "name": f"Docs {SUFFIX} v2"})
    await s("collection", {"action": "add_pages", "collection_id": "$collection", "page_ids": "$wpage"})
    await s(
        "collection",
        {"action": "list_pages", "collection_id": "$collection"},
        {"pagecol": lambda d: first(d, "page_collection_id")},
    )
    await s("collection", {"action": "search_pages", "collection_id": "$collection", "search": "Hand"})
    await s("collection", {"action": "remove_page", "collection_id": "$collection", "page_collection_id": "$pagecol"})
    await s("page", {"action": "set_collection", "page_id": "$wpage", "collection_id": "$collection"})
    await s("collection", {"action": "list_members", "collection_id": "$collection"})
    await s(
        "collection",
        {"action": "add_member", "collection_id": "$collection", "user_id": "$teammate", "member_access": "edit"},
        {"cmember": "id"},
    )
    await s(
        "collection",
        {
            "action": "update_member",
            "collection_id": "$collection",
            "collection_member_id": "$cmember",
            "member_access": "view",
        },
    )
    await s(
        "collection", {"action": "remove_member", "collection_id": "$collection", "collection_member_id": "$cmember"}
    )
    await s("collection", {"action": "delete", "collection_id": "$collection"})
    await s("page", {"action": "archive", "project_id": P, "page_id": "$page"})
    await s("page", {"action": "archive", "project_id": P, "page_id": "$page", "archive": False})
    await s("page", {"action": "delete", "project_id": P, "page_id": "$page"}, expect_error="archived before")
    await s("page", {"action": "archive", "project_id": P, "page_id": "$page"})
    await s("page", {"action": "delete", "project_id": P, "page_id": "$page"})
    await s("page", {"action": "archive", "page_id": "$wpage"})
    await s("page", {"action": "delete", "page_id": "$wpage"})

    # Archive a work item: it must be in a completed state first
    await s("workitem", {"action": "update", "project_id": P, "workitem_id": "$w2", "state": "$done_state"})
    await s("workitem", {"action": "archive", "project_id": P, "workitem_id": "$w2"})
    await s("workitem", {"action": "list_archived", "project_id": P})
    await s("workitem", {"action": "archive", "project_id": P, "workitem_id": "$w2", "archive": False})

    # Cleanup
    await s("project_estimate", {"action": "delete", "project_id": P})
    await s("workitem_type", {"action": "delete", "workitem_type_id": "$wtype"}, expect_error="use the type")
    await s("workitem", {"action": "delete", "project_id": P, "workitem_id": "$w1"})
    await s("workitem", {"action": "delete", "project_id": P, "workitem_id": "$w2"})
    await s("workitem_type", {"action": "delete", "workitem_type_id": "$wtype"})
    await s("label", {"action": "delete", "project_id": P, "label_id": "$label"})
    await s("state", {"action": "delete", "project_id": P, "state_id": "$state"})
    await s("project", {"action": "archive", "project_id": P})
    await s("project", {"action": "unarchive", "project_id": P})
    await s("project", {"action": "delete", "project_id": P})


async def main() -> int:
    url = os.environ.get("MCP_URL", "http://localhost:8211/mcp")
    headers = {"Authorization": f"Bearer {os.environ['PLANE_PAT']}", "X-Workspace-slug": os.environ["PLANE_WORKSPACE"]}
    async with Client(StreamableHttpTransport(url, headers=headers), timeout=120) as client:
        tools = await client.list_tools()
        await scenario(client)

    declared = {
        f"{t.name}.{a}" for t in tools for a in (t.inputSchema["properties"].get("action", {}).get("enum") or ["read"])
    }
    ran = {name for name, _, _ in RESULTS}
    failed = [r for r in RESULTS if r[1] == "FAIL"]
    for name, status, detail in RESULTS:
        print(f"{status:8} {name}" + (f"\n         {detail}" if status == "FAIL" else ""))
    print(
        f"\n{len(tools)} tools, {len(declared)} actions declared; {len(ran & declared)} exercised; "
        f"{sum(r[1] != 'FAIL' for r in RESULTS)} passed, {len(failed)} failed"
    )
    missing = sorted(declared - ran)
    if missing:
        print("not exercised:", ", ".join(missing))
    return 1 if failed or missing else 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
