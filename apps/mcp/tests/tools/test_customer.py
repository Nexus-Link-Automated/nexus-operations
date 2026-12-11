"""customer, customer_request and customer_property: the actions the web app's Customers screens added."""

from __future__ import annotations

import pytest


def test_list_passes_search_and_filters(registered, spy):
    registered["customer"].fn(
        action="list",
        query="acme",
        workitem_id="wi-1",
        property_filter=["prop-1:opt-1", "prop-2:true"],
        per_page=20,
    )
    call = spy.recorder.only()
    assert call.method == "customers.list"
    assert call.kwargs["params"] == {
        "per_page": 20,
        "query": "acme",
        "work_item_id": "wi-1",
        "property_filter": ["prop-1:opt-1", "prop-2:true"],
    }


def test_list_takes_one_property_filter_as_a_string(registered, spy):
    registered["customer"].fn(action="list", property_filter="prop-1:Gold")
    assert spy.recorder.only().kwargs["params"] == {"property_filter": ["prop-1:Gold"]}


def test_list_keeps_the_commas_inside_a_filter_value(registered, spy):
    a, b = "0b5ba1b0-6a4e-4a39-9b51-7f2b6a1e0c11", "1c6cb2c1-7b5f-4b4a-8c62-8a3c7b2f1d22"
    registered["customer"].fn(action="list", property_filter=f"{a}:Hello, world, {b}:true")
    assert spy.recorder.only().kwargs["params"] == {"property_filter": [f"{a}:Hello, world", f"{b}:true"]}


def test_list_without_filters_sends_no_params(registered, spy):
    registered["customer"].fn(action="list")
    assert spy.recorder.only().kwargs["params"] is None


def test_the_list_description_explains_the_filters(registered):
    description = registered["customer"].description
    assert "workitem_id" in description and "property_filter" in description


def test_convert_creates_the_work_item_through_the_request(registered, spy):
    spy.returns["customer_endpoints.convert_request"] = {"work_item": {"id": "wi-9"}, "customer_request": {}}
    result = registered["customer_request"].fn(
        action="convert", customer_id="c-1", request_id="r-1", project_id="p-1", priority="high"
    )
    call = spy.recorder.only()
    assert call.method == "customer_endpoints.convert_request"
    assert call.kwargs == {
        "workspace_slug": "acme",
        "customer_id": "c-1",
        "request_id": "r-1",
        "data": {"project_id": "p-1", "priority": "high"},
    }
    assert result["work_item"]["id"] == "wi-9"


def test_convert_sends_name_and_state_when_given(registered, spy):
    registered["customer_request"].fn(
        action="convert", customer_id="c-1", request_id="r-1", project_id="p-1", name="Export", state_id="s-1"
    )
    assert spy.recorder.only().kwargs["data"] == {"project_id": "p-1", "name": "Export", "state_id": "s-1"}


@pytest.mark.parametrize(
    ("args", "missing"),
    [
        ({"customer_id": "c-1", "request_id": "r-1"}, "project_id"),
        ({"customer_id": "c-1", "project_id": "p-1"}, "request_id"),
        ({"request_id": "r-1", "project_id": "p-1"}, "customer_id"),
    ],
)
def test_convert_names_what_is_missing(args, missing, registered, spy):
    result = registered["customer_request"].fn(action="convert", **args)
    assert isinstance(result, str) and missing in result
    assert not spy.recorder.calls


def test_delete_option_reaches_its_endpoint(registered, spy):
    assert registered["customer_property"].fn(action="delete_option", property_id="prop-1", option_id="opt-1") is None
    call = spy.recorder.only()
    assert (call.method, call.kwargs) == (
        "customer_endpoints.delete_property_option",
        {"workspace_slug": "acme", "property_id": "prop-1", "option_id": "opt-1"},
    )


@pytest.mark.parametrize(
    ("args", "missing"), [({"property_id": "prop-1"}, "option_id"), ({"option_id": "o"}, "property_id")]
)
def test_delete_option_names_what_is_missing(args, missing, registered, spy):
    result = registered["customer_property"].fn(action="delete_option", **args)
    assert isinstance(result, str) and missing in result
    assert not spy.recorder.calls


def test_delete_option_is_flagged_destructive(registered):
    assert "delete_option" in registered["customer_property"].description
