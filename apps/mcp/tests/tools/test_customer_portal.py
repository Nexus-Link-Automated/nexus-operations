"""customer: the customer portal actions (workspace settings, a customer's portal switch, contacts, invites)."""

from __future__ import annotations

import pytest


def call(registered, **kwargs):
    return registered["customer"].fn(**kwargs)


def test_get_portal_reads_the_workspace_settings_or_a_customer(registered, spy):
    spy.returns["customer_endpoints.portal_settings"] = {"enabled": True}
    assert call(registered, action="get_portal") == {"enabled": True}
    assert spy.recorder.only().method == "customer_endpoints.portal_settings"
    spy.recorder.calls.clear()
    call(registered, action="get_portal", customer_id="c-1")
    recorded = spy.recorder.only()
    assert (recorded.method, recorded.kwargs) == (
        "customer_endpoints.customer_portal",
        {"workspace_slug": "acme", "customer_id": "c-1"},
    )


def test_set_portal_for_the_workspace_sends_only_what_is_given(registered, spy):
    call(registered, action="set_portal", enabled=True, display_name="Acme Help", project_id="p-1")
    recorded = spy.recorder.only()
    assert recorded.method == "customer_endpoints.update_portal_settings"
    assert recorded.kwargs["data"] == {"enabled": True, "display_name": "Acme Help", "intake_project_id": "p-1"}
    spy.recorder.calls.clear()
    call(registered, action="set_portal", logo_url="", project_id="")
    assert spy.recorder.only().kwargs["data"] == {"logo_url": "", "intake_project_id": ""}


def test_set_portal_for_a_customer_needs_enabled(registered, spy):
    result = call(registered, action="set_portal", customer_id="c-1")
    assert isinstance(result, str) and "enabled" in result
    assert not spy.recorder.calls
    call(registered, action="set_portal", customer_id="c-1", enabled=False)
    recorded = spy.recorder.only()
    assert (recorded.method, recorded.kwargs) == (
        "customer_endpoints.update_customer_portal",
        {"workspace_slug": "acme", "customer_id": "c-1", "data": {"enabled": False}},
    )


def test_set_portal_without_anything_to_change(registered, spy):
    result = call(registered, action="set_portal")
    assert isinstance(result, str) and "enabled" in result
    assert not spy.recorder.calls


def test_contacts(registered, spy):
    call(registered, action="add_contact", customer_id="c-1", email="ada@acme.test", name="Ada", invite=True)
    recorded = spy.recorder.only()
    assert recorded.method == "customer_endpoints.add_contact"
    assert recorded.kwargs["data"] == {"email": "ada@acme.test", "name": "Ada", "invite": True}
    spy.recorder.calls.clear()
    call(registered, action="add_contact", customer_id="c-1", email="bob@acme.test")
    assert spy.recorder.only().kwargs["data"] == {"email": "bob@acme.test"}
    spy.recorder.calls.clear()

    call(registered, action="update_contact", customer_id="c-1", contact_id="k-1", enabled=False)
    recorded = spy.recorder.only()
    assert recorded.method == "customer_endpoints.update_contact"
    assert recorded.kwargs == {
        "workspace_slug": "acme",
        "customer_id": "c-1",
        "contact_id": "k-1",
        "data": {"is_active": False},
    }
    spy.recorder.calls.clear()

    assert call(registered, action="remove_contact", customer_id="c-1", contact_id="k-1") is None
    assert spy.recorder.only().method == "customer_endpoints.remove_contact"
    spy.recorder.calls.clear()

    call(registered, action="invite_contact", customer_id="c-1", contact_id="k-1")
    recorded = spy.recorder.only()
    assert (recorded.method, recorded.kwargs) == (
        "customer_endpoints.invite_contact",
        {"workspace_slug": "acme", "customer_id": "c-1", "contact_id": "k-1"},
    )


@pytest.mark.parametrize(
    ("args", "missing"),
    [
        ({"action": "add_contact", "email": "a@b.c"}, "customer_id"),
        ({"action": "add_contact", "customer_id": "c-1"}, "email"),
        ({"action": "update_contact", "customer_id": "c-1"}, "contact_id"),
        ({"action": "update_contact", "customer_id": "c-1", "contact_id": "k-1"}, "name or enabled"),
        ({"action": "remove_contact", "customer_id": "c-1"}, "contact_id"),
        ({"action": "invite_contact", "contact_id": "k-1"}, "customer_id"),
    ],
)
def test_portal_actions_name_what_is_missing(args, missing, registered, spy):
    result = call(registered, **args)
    assert isinstance(result, str) and missing in result
    assert not spy.recorder.calls


def test_remove_contact_is_flagged_destructive_and_the_reads_are_reads(registered):
    from plane_mcp.tools import customer

    actions = {action.name: action for action in customer.ACTIONS}
    assert actions["remove_contact"].destructive
    assert actions["get_portal"].read
    assert not actions["invite_contact"].read
