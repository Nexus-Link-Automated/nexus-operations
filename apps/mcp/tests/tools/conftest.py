"""Fixtures for the consolidated surface. No network, no credentials."""

from __future__ import annotations

import asyncio
import os

import pytest
from fastmcp import FastMCP

os.environ.setdefault("PLANE_API_KEY", "test")
os.environ.setdefault("PLANE_WORKSPACE_SLUG", "test")

from plane import PlaneClient  # noqa: E402

from plane_mcp.tools import (  # noqa: E402
    automation,
    bot_member,
    coding_job,
    coding_machine,
    customer,
    dashboard,
    intake_channel,
    message,
    sla,
    usage,
    workspace,
)
from plane_mcp.tools import register_tools as register_v2  # noqa: E402
from plane_mcp.tools.registry import RESOURCES, alias_table, unmapped_table  # noqa: E402

from ._retired_names import RETIRED_TOOL_NAMES  # noqa: E402
from ._spyclient import SpyClient, _Namespace  # noqa: E402


def _run(coro):
    return asyncio.get_event_loop_policy().new_event_loop().run_until_complete(coro)


class _AllFeaturesOn:
    """A workspace feature set with everything enabled."""

    def model_dump(self):
        return {"initiatives": True, "customers": True, "releases": True, "epics": True}


@pytest.fixture(scope="session")
def resource_modules():
    return RESOURCES


@pytest.fixture(scope="session")
def registered():
    """Every tool as registered, keyed by name."""
    mcp = FastMCP("conformance")
    register_v2(mcp, legacy_names=False)
    return {tool.name: tool for tool in _run(mcp.list_tools())}


@pytest.fixture(scope="session")
def listing(registered):
    """The advertised listing, as a client receives it."""
    return [tool.to_mcp_tool().model_dump(exclude_none=True) for tool in registered.values()]


@pytest.fixture(scope="session")
def aliases():
    return alias_table()


@pytest.fixture(scope="session")
def unmapped():
    return unmapped_table()


@pytest.fixture(scope="session")
def retired_tool_names():
    """The names this server exposed before consolidation. A frozen record."""
    return RETIRED_TOOL_NAMES


@pytest.fixture
def spy(monkeypatch):
    """Swap the Plane client for a recording stand-in, across every resource module.

    Every resource module imports `get_plane_client_context` by value, so each
    module's own reference is patched rather than the definition site.
    """
    client = SpyClient()
    # Resources gated on a workspace feature probe it first; answer yes so the
    # dispatch under test is what gets exercised.
    client.returns["workspaces.get_features"] = _AllFeaturesOn()
    # work_log's time reports and collection's project page search are endpoints plane-sdk has no method for.
    from plane_mcp.tools import collection as collection_tool
    from plane_mcp.tools import work_log as work_log_tool

    config = PlaneClient(api_key="spy", base_url="http://spy.invalid").config
    reports, searches = work_log_tool.WorkLogReports(config), collection_tool.CollectionEndpoints(config)
    monkeypatch.setattr(work_log_tool, "work_log_reports", lambda _c: _Namespace(client, reports, "work_log_reports"))
    monkeypatch.setattr(
        collection_tool, "collection_endpoints", lambda _c: _Namespace(client, searches, "collection_endpoints")
    )
    for mod in RESOURCES:
        if hasattr(mod, "get_plane_client_context"):
            monkeypatch.setattr(mod, "get_plane_client_context", lambda: (client, "acme"))
    # coding_job, coding_machine and the customer tools reach endpoints plane-sdk has no resource for through their
    # own BaseResource; record those calls the same way, bound against those classes' signatures.
    coding_jobs = coding_job.CodingJobs(PlaneClient(api_key="spy", base_url="http://spy.invalid").config)
    monkeypatch.setattr(coding_job, "coding_jobs", lambda _client: _Namespace(client, coding_jobs, "coding_jobs"))
    bots = bot_member.BotMembers(PlaneClient(api_key="spy", base_url="http://spy.invalid").config)
    monkeypatch.setattr(bot_member, "bot_members", lambda _client: _Namespace(client, bots, "bot_members"))
    machines = coding_machine.CodingMachines(PlaneClient(api_key="spy", base_url="http://spy.invalid").config)
    monkeypatch.setattr(
        coding_machine, "coding_machines", lambda _client: _Namespace(client, machines, "coding_machines")
    )
    endpoints = customer.CustomerEndpoints(PlaneClient(api_key="spy", base_url="http://spy.invalid").config)
    monkeypatch.setattr(
        customer, "customer_endpoints", lambda _client: _Namespace(client, endpoints, "customer_endpoints")
    )
    chat = message.Chat(PlaneClient(api_key="spy", base_url="http://spy.invalid").config)
    monkeypatch.setattr(message, "chat", lambda _client: _Namespace(client, chat, "chat"))
    rules = automation.Automations(PlaneClient(api_key="spy", base_url="http://spy.invalid").config)
    monkeypatch.setattr(automation, "automations", lambda _client: _Namespace(client, rules, "automations"))
    slas = sla.SLA(PlaneClient(api_key="spy", base_url="http://spy.invalid").config)
    monkeypatch.setattr(sla, "sla_api", lambda _client: _Namespace(client, slas, "sla"))
    channels = intake_channel.IntakeChannels(PlaneClient(api_key="spy", base_url="http://spy.invalid").config)
    monkeypatch.setattr(
        intake_channel, "intake_channels", lambda _client: _Namespace(client, channels, "intake_channels")
    )
    usage_resource = usage.Usage(PlaneClient(api_key="spy", base_url="http://spy.invalid").config)
    monkeypatch.setattr(usage, "usage_api", lambda _client: _Namespace(client, usage_resource, "usage"))
    board = dashboard.Dashboard(PlaneClient(api_key="spy", base_url="http://spy.invalid").config)
    monkeypatch.setattr(dashboard, "dashboard_api", lambda _client: _Namespace(client, board, "dashboard"))
    # Not `searches`: the collection page search spy above closes over that name.
    workspace_searches = workspace.WorkspaceSearch(PlaneClient(api_key="spy", base_url="http://spy.invalid").config)
    monkeypatch.setattr(
        workspace, "workspace_search", lambda _client: _Namespace(client, workspace_searches, "workspace_search")
    )
    return client


@pytest.fixture(scope="session")
def registered_with_aliases():
    """Every retired tool name as it resolves, keyed by name.

    Aliases are absent from `list_tools` by design, so they have to be fetched
    one at a time through `get_tool`.
    """
    mcp = FastMCP("aliases")
    register_v2(mcp)
    return {name: _run(mcp.get_tool(name)) for name in alias_table()}
