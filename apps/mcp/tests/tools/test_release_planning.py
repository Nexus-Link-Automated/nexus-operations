"""release, milestone and initiative: the actions the web app's Releases, Milestones and Initiatives screens added."""

from __future__ import annotations

import pytest


def test_release_list_filters_by_work_item(registered, spy):
    registered["release"].fn(action="list", workitem_id="wi-1", per_page=10)
    call = spy.recorder.only()
    assert call.method == "releases.list"
    assert call.kwargs["params"] == {"per_page": 10, "work_item_id": "wi-1"}


def test_release_list_without_a_filter_sends_only_the_page(registered, spy):
    registered["release"].fn(action="list")
    assert "work_item_id" not in spy.recorder.only().kwargs["params"]


def test_generate_changelog_drafts_without_saving_by_default(registered, spy):
    spy.returns["releases._post"] = {"description_html": "<h3>Completed</h3>"}
    result = registered["release"].fn(action="generate_changelog", release_id="r-1")
    call = spy.recorder.only()
    assert call.method == "releases._post"
    assert call.kwargs == {"endpoint": "acme/releases/r-1/changelog/generate", "data": {"save": False}}
    assert result["description_html"] == "<h3>Completed</h3>"


def test_generate_changelog_can_save(registered, spy):
    registered["release"].fn(action="generate_changelog", release_id="r-1", save=True)
    assert spy.recorder.only().kwargs["data"] == {"save": True}


def test_generate_changelog_needs_the_release(registered, spy):
    result = registered["release"].fn(action="generate_changelog")
    assert isinstance(result, str) and "release_id" in result
    assert not spy.recorder.calls


def test_generate_changelog_posts_to_its_route():
    from plane import PlaneClient

    client = PlaneClient(api_key="k", base_url="http://plane.invalid")
    assert client.releases._build_url("acme/releases/r-1/changelog/generate").endswith(
        "/workspaces/acme/releases/r-1/changelog/generate/"
    )


def test_milestone_list_filters_by_work_item(registered, spy):
    registered["milestone"].fn(action="list", project_id="p-1", workitem_id="wi-1")
    call = spy.recorder.only()
    assert call.method == "milestones.list"
    assert call.kwargs["project_id"] == "p-1"
    assert call.kwargs["params"]["work_item_id"] == "wi-1"


def test_initiative_list_filters_by_work_item(registered, spy):
    registered["initiative"].fn(action="list", workitem_id="wi-1")
    call = next(call for call in spy.recorder.calls if call.method == "initiatives.list")
    assert call.kwargs["params"] == {"work_item_id": "wi-1"}


def test_initiative_list_without_a_filter_sends_no_params(registered, spy):
    registered["initiative"].fn(action="list")
    call = next(call for call in spy.recorder.calls if call.method == "initiatives.list")
    assert call.kwargs["params"] is None


@pytest.mark.parametrize("tool", ["release", "milestone", "initiative"])
def test_the_descriptions_name_the_filter(tool, registered):
    assert "workitem_id" in registered[tool].description


def test_the_release_description_names_generate_changelog(registered):
    assert "generate_changelog" in registered["release"].description
