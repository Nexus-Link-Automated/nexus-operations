"""work_log time reports and logged_on; collection and page tools filing project pages."""

from __future__ import annotations

from types import SimpleNamespace

W = {"project_id": "p", "workitem_id": "w"}


def test_create_and_update_send_logged_on(registered, spy):
    registered["work_log"].fn(action="create", **W, duration=90, description="pairing", logged_on="2026-12-08")
    registered["work_log"].fn(action="update", **W, work_log_id="l", logged_on="2026-12-07")
    create, update = spy.recorder.calls
    assert create.method == "work_items.work_logs.create"
    assert create.kwargs["data"] == {"duration": 90, "description": "pairing", "logged_on": "2026-12-08"}
    assert update.method == "work_items.work_logs.update"
    assert update.kwargs["data"] == {"logged_on": "2026-12-07"}


def test_create_without_logged_on_leaves_the_day_to_the_api(registered, spy):
    registered["work_log"].fn(action="create", **W, duration=15)
    assert spy.recorder.only().kwargs["data"] == {"duration": 15}


def test_mine_needs_no_project_and_sends_only_the_range_given(registered, spy):
    registered["work_log"].fn(action="mine")
    registered["work_log"].fn(action="mine", date_from="2026-12-01", date_to="2026-12-07")
    first, second = spy.recorder.calls
    assert first.method == "work_log_reports.mine" and first.kwargs["params"] == {}
    assert second.kwargs == {"workspace_slug": "acme", "params": {"date_from": "2026-12-01", "date_to": "2026-12-07"}}


def test_report_needs_a_project(registered, spy):
    result = registered["work_log"].fn(action="report")
    assert result.startswith("Error:") and "project_id" in result
    assert not spy.recorder.calls


def test_report_sends_its_filters(registered, spy):
    registered["work_log"].fn(action="report", project_id="p")
    registered["work_log"].fn(
        action="report", project_id="p", date_from="2026-12-01", member_id="u-1", include_entries=True
    )
    first, second = spy.recorder.calls
    assert first.method == "work_log_reports.report"
    assert first.kwargs == {"workspace_slug": "acme", "project_id": "p", "params": {}}
    assert second.kwargs["params"] == {"date_from": "2026-12-01", "member_id": "u-1", "include_entries": "true"}


def test_the_report_endpoints_are_the_api_paths():
    from plane import PlaneClient

    from plane_mcp.tools.work_log import WorkLogReports

    reports = WorkLogReports(PlaneClient(api_key="k", base_url="http://api.test").config)
    assert reports._build_url("acme/my-worklogs").endswith("/workspaces/acme/my-worklogs/")
    assert reports._build_url("acme/projects/p/worklog-report").endswith("/workspaces/acme/projects/p/worklog-report/")


def test_search_pages_for_a_project_uses_the_project_filter(registered, spy):
    registered["collection"].fn(action="search_pages", collection_id="c", project_id="p", search="run")
    call = spy.recorder.only()
    assert call.method == "collection_endpoints.search_pages"
    assert call.kwargs == {
        "workspace_slug": "acme",
        "collection_id": "c",
        "params": {"project_id": "p", "search": "run"},
    }


def test_search_pages_without_a_project_is_the_sdk_search(registered, spy):
    registered["collection"].fn(action="search_pages", collection_id="c")
    assert spy.recorder.only().method == "collections.pages.search"


def test_set_collection_reads_a_project_page_from_its_project(registered, spy):
    spy.returns["pages.retrieve_project_page"] = SimpleNamespace(collection_id=None, page_collection_id=None)
    spy.returns["collections.pages.add"] = [SimpleNamespace(id="f-1")]
    result = registered["page"].fn(action="set_collection", page_id="pg", collection_id="c", project_id="p")
    assert spy.recorder.methods == ["pages.retrieve_project_page", "collections.pages.add"]
    assert spy.recorder.calls[0].kwargs == {"workspace_slug": "acme", "project_id": "p", "page_id": "pg"}
    assert result == {"page_id": "pg", "collection_id": "c", "page_collection_id": "f-1"}


def test_create_files_a_new_project_page_in_a_collection(registered, spy):
    registered["page"].fn(
        action="create", name="Runbook", description_html="<p>x</p>", project_id="p", collection_id="c"
    )
    call = spy.recorder.only()
    assert call.method == "pages.create_project_page"
    assert str(call.kwargs["data"].collection_id) == "c"
