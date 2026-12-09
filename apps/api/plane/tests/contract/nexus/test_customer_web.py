# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""What the web app's Customers screens need from the customer API.

Search, sort, property and work item filters on the customer list; turning a request into a work item; removing a
property option; and the session routes under /api/ that mirror /api/v1/.
"""

import json
from unittest import mock
from uuid import uuid4

import pytest
from django.utils import timezone
from rest_framework.test import APIClient

from plane.db.models import Issue, Project, ProjectMember, State, User, Workspace, WorkspaceMember
from plane.nexus.models import (
    Customer,
    CustomerProperty,
    CustomerPropertyOption,
    CustomerPropertyValue,
    CustomerRequest,
    CustomerWorkItem,
)

from .conftest import ADMIN, GUEST, MEMBER
from .test_work_item_support import make_issue

M = "plane.models.customers"


@pytest.fixture
def customers(workspace):
    return [
        Customer.objects.create(workspace=workspace, name="beta Labs", email="ops@beta.test", employees=50),
        Customer.objects.create(workspace=workspace, name="Acme", domain="Retail", employees=500),
        Customer.objects.create(workspace=workspace, name="Cyberdyne", website_url="https://cyber.test"),
    ]


def ids(res):
    return [str(row["id"]) for row in res.data["results"]]


def value(workspace, customer, prop, raw, option=None):
    return CustomerPropertyValue.objects.create(
        workspace=workspace, customer=customer, property=prop, value=raw, value_option=option
    )


@pytest.mark.contract
class TestCustomerListQuery:
    def test_search_matches_name_email_website_and_industry(self, client, ws_url, customers):
        beta, acme, cyber = customers
        assert ids(client.get(ws_url("customers/"), {"query": "BETA.test"})) == [str(beta.id)]
        assert ids(client.get(ws_url("customers/"), {"query": "retail"})) == [str(acme.id)]
        assert ids(client.get(ws_url("customers/"), {"search": "cyber.test"})) == [str(cyber.id)]
        assert ids(client.get(ws_url("customers/"), {"query": "nothing-like-it"})) == []

    def test_order_by(self, client, ws_url, workspace, customers, sdk):
        beta, acme, cyber = customers
        res = client.get(ws_url("customers/"), {"order_by": "name"})
        assert res.status_code == 200, res.data
        sdk(f"{M}.PaginatedCustomerResponse", res.data)
        # Case-insensitive: "beta Labs" sorts between Acme and Cyberdyne.
        assert ids(res) == [str(acme.id), str(beta.id), str(cyber.id)]
        assert ids(client.get(ws_url("customers/"), {"order_by": "-name"})) == [
            str(cyber.id),
            str(beta.id),
            str(acme.id),
        ]
        # Nulls last either way.
        assert ids(client.get(ws_url("customers/"), {"order_by": "-employees"}))[:2] == [str(acme.id), str(beta.id)]
        CustomerRequest.objects.create(workspace=workspace, customer=cyber, name="One")
        CustomerRequest.objects.create(workspace=workspace, customer=cyber, name="Two")
        CustomerRequest.objects.create(workspace=workspace, customer=beta, name="Three")
        assert ids(client.get(ws_url("customers/"), {"order_by": "-customer_request_count"})) == [
            str(cyber.id),
            str(beta.id),
            str(acme.id),
        ]

    def test_order_by_rejects_unknown_fields(self, client, ws_url, customers):
        for bad in ("password", "-workspace__owner", "name;drop"):
            res = client.get(ws_url("customers/"), {"order_by": bad})
            assert res.status_code == 400 and "order_by" in res.data["error"]

    def test_pages(self, client, ws_url, customers):
        first = client.get(ws_url("customers/"), {"order_by": "name", "per_page": 2})
        assert first.data["total_count"] == 3 and first.data["total_pages"] == 2
        assert first.data["next_page_results"] is True and len(first.data["results"]) == 2
        second = client.get(ws_url("customers/"), {"order_by": "name", "per_page": 2, "cursor": "2:1:0"})
        assert ids(second) == [str(customers[2].id)] and second.data["next_page_results"] is False

    def test_property_filters(self, client, ws_url, workspace, customers):
        beta, acme, cyber = customers
        tier = CustomerProperty.objects.create(
            workspace=workspace, name="tier", display_name="Tier", property_type="OPTION", is_multi=True
        )
        gold = CustomerPropertyOption.objects.create(workspace=workspace, property=tier, name="Gold")
        silver = CustomerPropertyOption.objects.create(workspace=workspace, property=tier, name="Silver")
        notes = CustomerProperty.objects.create(
            workspace=workspace, name="notes", display_name="Notes", property_type="TEXT"
        )
        vip = CustomerProperty.objects.create(
            workspace=workspace, name="vip", display_name="VIP", property_type="BOOLEAN"
        )
        value(workspace, beta, tier, str(gold.id), gold)
        value(workspace, acme, tier, str(silver.id), silver)
        value(workspace, cyber, tier, str(gold.id), gold)
        value(workspace, cyber, tier, str(silver.id), silver)
        value(workspace, acme, notes, "Renewal due in March")
        value(workspace, cyber, vip, "True")
        value(workspace, beta, vip, "False")

        def found(*filters):
            res = client.get(ws_url("customers/"), {"property_filter": list(filters), "order_by": "name"})
            assert res.status_code == 200, res.data
            return ids(res)

        assert found(f"{tier.id}:{gold.id}") == [str(beta.id), str(cyber.id)]
        # Values of one property: any of them.
        assert found(f"{tier.id}:{gold.id}", f"{tier.id}:{silver.id}") == [str(acme.id), str(beta.id), str(cyber.id)]
        # Different properties: all of them.
        assert found(f"{tier.id}:{gold.id}", f"{vip.id}:true") == [str(cyber.id)]
        assert found(f"{notes.id}:renewal") == [str(acme.id)]
        assert found(f"{vip.id}:FALSE") == [str(beta.id)]
        # A removed value no longer matches.
        CustomerPropertyValue.objects.filter(customer=beta, property=tier).update(deleted_at=timezone.now())
        assert found(f"{tier.id}:{gold.id}") == [str(cyber.id)]

    def test_property_filter_validation(self, client, ws_url, workspace, customers):
        prop = CustomerProperty.objects.create(workspace=workspace, name="p", display_name="P", property_type="TEXT")
        owner = User.objects.create(email=f"{uuid4().hex[:8]}@x.com", username=uuid4().hex[:12])
        elsewhere = Workspace.objects.create(name="E", slug=f"e-{uuid4().hex[:6]}", owner=owner)
        foreign = CustomerProperty.objects.create(workspace=elsewhere, name="p", display_name="P", property_type="TEXT")
        for bad in ("no-colon", f"{prop.id}:", "not-a-uuid:x", f"{uuid4()}:x", f"{foreign.id}:x"):
            res = client.get(ws_url("customers/"), {"property_filter": bad})
            assert res.status_code == 400, bad

    def test_work_item_filter(self, client, ws_url, workspace, project, customers):
        beta, acme, cyber = customers
        item = make_issue(project, "Shared bug")
        other = make_issue(project, "Unrelated")
        request = CustomerRequest.objects.create(workspace=workspace, customer=cyber, name="Via request")
        CustomerWorkItem.objects.create(workspace=workspace, customer=beta, issue=item)
        CustomerWorkItem.objects.create(workspace=workspace, customer=cyber, customer_request=request, issue=item)
        CustomerWorkItem.objects.create(workspace=workspace, customer=acme, issue=other)
        res = client.get(ws_url("customers/"), {"work_item_id": str(item.id), "order_by": "name"})
        assert ids(res) == [str(beta.id), str(cyber.id)]
        CustomerWorkItem.objects.filter(customer=beta).update(deleted_at=timezone.now())
        assert ids(client.get(ws_url("customers/"), {"work_item_id": str(item.id)})) == [str(cyber.id)]
        assert ids(client.get(ws_url("customers/"), {"work_item_id": str(uuid4())})) == []
        assert client.get(ws_url("customers/"), {"work_item_id": "x"}).status_code == 400

    def test_work_item_filter_hides_work_items_the_caller_cannot_view(
        self, client, make_user, ws_url, workspace, project, customers
    ):
        _, project_guest = make_user(MEMBER, workspace=workspace, project=project, project_role=GUEST)
        hidden = make_issue(project, "Not theirs")
        CustomerWorkItem.objects.create(workspace=workspace, customer=customers[0], issue=hidden)
        assert ids(client.get(ws_url("customers/"), {"work_item_id": str(hidden.id)})) == [str(customers[0].id)]
        assert ids(project_guest.get(ws_url("customers/"), {"work_item_id": str(hidden.id)})) == []

    def test_linked_work_items_carry_their_state(self, client, ws_url, workspace, project, customers, sdk):
        item = make_issue(project, "Has a state")
        CustomerWorkItem.objects.create(workspace=workspace, customer=customers[0], issue=item)
        res = client.get(ws_url(f"customers/{customers[0].id}/issues/"))
        assert res.status_code == 200
        row = sdk(f"{M}.CustomerWorkItem", res.data[0])
        assert row["state__name"] == item.state.name and row["state__group"] == item.state.group
        assert "state__color" in row


@pytest.fixture
def activity():
    with (
        mock.patch("plane.nexus.views.customer.issue_activity") as issue_activity,
        mock.patch("plane.nexus.views.customer.model_activity") as model_activity,
    ):
        yield issue_activity, model_activity


@pytest.fixture
def customer_request(workspace):
    customer = Customer.objects.create(workspace=workspace, name="Initech")
    return CustomerRequest.objects.create(
        workspace=workspace,
        customer=customer,
        name="TPS report export",
        description_html="<p>Every Friday</p>",
        description_stripped="Every Friday",
    )


def convert_url(ws_url, customer_request, base=None):
    url = ws_url(f"customers/{customer_request.customer_id}/requests/{customer_request.id}/convert/")
    return url.replace("/api/v1/", base) if base else url


@pytest.mark.contract
class TestConvertRequest:
    def test_creates_a_linked_work_item(
        self, client, ws_url, project, customer_request, activity, sdk, django_capture_on_commit_callbacks
    ):
        with django_capture_on_commit_callbacks(execute=True):
            res = client.post(convert_url(ws_url, customer_request), {"project_id": str(project.id)}, format="json")
        assert res.status_code == 201, res.data
        work_item = res.data["work_item"]
        issue = Issue.objects.get(pk=work_item["id"])
        assert issue.project_id == project.id and issue.name == "TPS report export"
        assert "Every Friday" in issue.description_html
        assert work_item["project__identifier"] == "NX" and work_item["sequence_id"] == issue.sequence_id
        assert issue.state_id is not None
        request_body = sdk(f"{M}.CustomerRequest", res.data["customer_request"])
        assert request_body["work_item_ids"] == [str(issue.id)]
        link = CustomerWorkItem.objects.get(issue=issue)
        assert link.customer_id == customer_request.customer_id and link.customer_request_id == customer_request.id
        issue_activity, model_activity = activity
        assert issue_activity.delay.call_args.kwargs["type"] == "issue.activity.created"
        assert issue_activity.delay.call_args.kwargs["issue_id"] == str(issue.id)
        assert model_activity.delay.call_args.kwargs["model_id"] == str(issue.id)

    def test_body_overrides_the_request(self, client, ws_url, project, create_user, customer_request, activity):
        state = State.objects.create(name="Doing", group="started", project=project, workspace=project.workspace)
        body = {
            "project_id": str(project.id),
            "name": "  Export TPS reports  ",
            "description_html": "<p>Custom</p>",
            "priority": "high",
            "state_id": str(state.id),
            "assignee_ids": [str(create_user.id)],
        }
        res = client.post(convert_url(ws_url, customer_request), body, format="json")
        assert res.status_code == 201, res.data
        issue = Issue.objects.get(pk=res.data["work_item"]["id"])
        assert issue.name == "Export TPS reports" and issue.priority == "high" and issue.state_id == state.id
        assert "Custom" in issue.description_html
        assert list(issue.assignees.values_list("id", flat=True)) == [create_user.id]

    def test_validation(self, client, ws_url, workspace, project, customer_request, activity):
        url = convert_url(ws_url, customer_request)
        assert client.post(url, {}, format="json").status_code == 400
        assert client.post(url, {"project_id": "nope"}, format="json").status_code == 400
        assert client.post(url, {"project_id": str(uuid4())}, format="json").status_code == 404
        other_project = Project.objects.create(name="Other", identifier="OT", workspace=workspace)
        foreign_state = State.objects.create(name="X", group="started", project=other_project, workspace=workspace)
        res = client.post(url, {"project_id": str(project.id), "state_id": str(foreign_state.id)}, format="json")
        assert res.status_code == 400
        assert client.post(url, {"project_id": str(project.id), "priority": "huge"}, format="json").status_code == 400
        assert not Issue.objects.filter(project=project).exists()
        assert not CustomerWorkItem.objects.exists()

    def test_project_must_be_live_and_in_the_workspace(self, client, ws_url, project, customer_request, activity):
        owner = User.objects.create(email=f"{uuid4().hex[:8]}@x.com", username=uuid4().hex[:12])
        elsewhere = Workspace.objects.create(name="E", slug=f"e-{uuid4().hex[:6]}", owner=owner)
        foreign = Project.objects.create(name="F", identifier="FF", workspace=elsewhere)
        url = convert_url(ws_url, customer_request)
        assert client.post(url, {"project_id": str(foreign.id)}, format="json").status_code == 404
        project.archived_at = timezone.now()
        project.save()
        assert client.post(url, {"project_id": str(project.id)}, format="json").status_code == 404

    def test_permissions(self, make_user, ws_url, workspace, project, customer_request, guest_client, outsider_client):
        url = convert_url(ws_url, customer_request)
        body = {"project_id": str(project.id)}
        _, not_in_project = make_user(MEMBER, workspace=workspace)
        _, project_guest = make_user(MEMBER, workspace=workspace, project=project, project_role=GUEST)
        _, project_member = make_user(MEMBER, workspace=workspace, project=project)
        _, ws_admin_not_in_project = make_user(ADMIN, workspace=workspace)
        assert not_in_project.post(url, body, format="json").status_code == 403
        assert project_guest.post(url, body, format="json").status_code == 403
        assert ws_admin_not_in_project.post(url, body, format="json").status_code == 403
        assert guest_client.post(url, body, format="json").status_code == 403
        assert outsider_client.post(url, body, format="json").status_code == 403
        assert not Issue.objects.filter(project=project).exists()
        with (
            mock.patch("plane.nexus.views.customer.issue_activity"),
            mock.patch("plane.nexus.views.customer.model_activity"),
        ):
            assert project_member.post(url, body, format="json").status_code == 201

    def test_another_customers_request_404s(self, client, ws_url, workspace, project, customer_request, activity):
        other = Customer.objects.create(workspace=workspace, name="Other")
        url = ws_url(f"customers/{other.id}/requests/{customer_request.id}/convert/")
        assert client.post(url, {"project_id": str(project.id)}, format="json").status_code == 404
        CustomerRequest.objects.filter(pk=customer_request.pk).update(deleted_at=timezone.now())
        assert (
            client.post(
                convert_url(ws_url, customer_request), {"project_id": str(project.id)}, format="json"
            ).status_code
            == 404
        )


@pytest.fixture
def option_property(workspace):
    prop = CustomerProperty.objects.create(
        workspace=workspace, name="tier", display_name="Tier", property_type="OPTION"
    )
    gold = CustomerPropertyOption.objects.create(workspace=workspace, property=prop, name="Gold")
    silver = CustomerPropertyOption.objects.create(workspace=workspace, property=prop, name="Silver")
    return prop, gold, silver


@pytest.mark.contract
class TestDeleteOption:
    def test_removes_the_option_and_the_values_that_picked_it(self, client, ws_url, workspace, option_property):
        prop, gold, silver = option_property
        acme = Customer.objects.create(workspace=workspace, name="Acme")
        beta = Customer.objects.create(workspace=workspace, name="Beta")
        value(workspace, acme, prop, str(gold.id), gold)
        value(workspace, beta, prop, str(silver.id), silver)
        res = client.delete(ws_url(f"customer-properties/{prop.id}/options/{gold.id}/"))
        assert res.status_code == 204
        options = client.get(ws_url(f"customer-properties/{prop.id}/")).data["options"]
        assert [o["name"] for o in options] == ["Silver"]
        assert client.get(ws_url(f"customers/{acme.id}/property-values/")).data == {}
        assert client.get(ws_url(f"customers/{beta.id}/property-values/")).data == {str(prop.id): [str(silver.id)]}
        # The name is free again.
        res = client.patch(ws_url(f"customer-properties/{prop.id}/"), {"options": [{"name": "Gold"}]}, format="json")
        assert res.status_code == 200, res.data
        assert client.delete(ws_url(f"customer-properties/{prop.id}/options/{gold.id}/")).status_code == 404

    def test_option_of_another_property_404s(self, client, ws_url, workspace, option_property):
        prop, gold, _ = option_property
        other = CustomerProperty.objects.create(workspace=workspace, name="o", display_name="O", property_type="OPTION")
        assert client.delete(ws_url(f"customer-properties/{other.id}/options/{gold.id}/")).status_code == 404
        assert CustomerPropertyOption.objects.filter(pk=gold.pk).exists()

    def test_admins_only(self, member_client, guest_client, outsider_client, ws_url, option_property):
        prop, gold, _ = option_property
        url = ws_url(f"customer-properties/{prop.id}/options/{gold.id}/")
        for api in (member_client, guest_client, outsider_client):
            assert api.delete(url).status_code == 403
        assert CustomerPropertyOption.objects.filter(pk=gold.pk).exists()


def _browser(user, origin="http://testserver") -> APIClient:
    """A real session, as the web app has: login cookie, and the app's own origin on writes."""
    client = APIClient(HTTP_ORIGIN=origin)
    client.force_login(user)
    return client


@pytest.fixture
def app_url(workspace):
    return lambda suffix="": f"/api/workspaces/{workspace.slug}/{suffix}"


@pytest.mark.contract
class TestWebAppRoutes:
    def test_every_customer_route_on_the_session(self, create_user, app_url, workspace, project, activity):
        browser = _browser(create_user)
        res = browser.post(
            app_url("customer-properties/"),
            {"display_name": "Tier", "property_type": "OPTION", "options": [{"name": "Gold"}, {"name": "Silver"}]},
            format="json",
        )
        assert res.status_code == 201, res.data
        prop_id, gold_id = res.data["id"], res.data["options"][0]["id"]
        assert browser.get(app_url("customer-properties/")).data["results"][0]["id"] == prop_id
        assert (
            browser.patch(app_url(f"customer-properties/{prop_id}/"), {"description": "d"}, format="json").status_code
            == 200
        )

        res = browser.post(app_url("customers/"), {"name": "Acme", "email": "a@acme.test"}, format="json")
        assert res.status_code == 201, res.data
        cid = res.data["id"]
        assert browser.get(app_url("customers/"), {"query": "acme", "order_by": "name"}).data["total_count"] == 1
        assert browser.patch(app_url(f"customers/{cid}/"), {"stage": "lead"}, format="json").data["stage"] == "lead"
        values = {"customer_property_values": {prop_id: [gold_id]}}
        assert browser.post(app_url(f"customers/{cid}/property-values/"), values, format="json").status_code == 200
        res = browser.get(app_url("customers/"), {"property_filter": f"{prop_id}:{gold_id}"})
        assert [row["id"] for row in res.data["results"]] == [cid]
        res = browser.patch(app_url(f"customers/{cid}/property-values/{prop_id}/"), {"values": []}, format="json")
        assert res.status_code == 200

        res = browser.post(app_url(f"customers/{cid}/requests/"), {"name": "SSO"}, format="json")
        assert res.status_code == 201, res.data
        rid = res.data["id"]
        assert (
            browser.patch(
                app_url(f"customers/{cid}/requests/{rid}/"), {"link": "https://x.test"}, format="json"
            ).status_code
            == 200
        )
        res = browser.post(
            app_url(f"customers/{cid}/requests/{rid}/convert/"), {"project_id": str(project.id)}, format="json"
        )
        assert res.status_code == 201, res.data
        issue_id = str(res.data["work_item"]["id"])
        assert [str(row["id"]) for row in browser.get(app_url(f"customers/{cid}/issues/")).data] == [issue_id]
        res = browser.get(app_url("customers/"), {"work_item_id": issue_id})
        assert [row["id"] for row in res.data["results"]] == [cid]
        other = make_issue(project, "Link me")
        res = browser.post(app_url(f"customers/{cid}/issues/"), {"issue_ids": [str(other.id)]}, format="json")
        assert res.status_code == 201
        assert browser.delete(app_url(f"customers/{cid}/issues/{other.id}/")).status_code == 204

        assert browser.delete(app_url(f"customer-properties/{prop_id}/options/{gold_id}/")).status_code == 204
        assert browser.delete(app_url(f"customers/{cid}/requests/{rid}/")).status_code == 204
        assert browser.delete(app_url(f"customer-properties/{prop_id}/")).status_code == 204
        assert browser.delete(app_url(f"customers/{cid}/")).status_code == 204
        assert browser.get(app_url(f"customers/{cid}/")).status_code == 404

    def test_writes_from_another_origin_are_refused(self, create_user, app_url):
        browser = _browser(create_user, origin="https://elsewhere.example")
        assert browser.post(app_url("customers/"), {"name": "Evil"}, format="json").status_code == 403
        assert not Customer.objects.exists()
        # Reads carry no origin check.
        assert browser.get(app_url("customers/")).status_code == 200

    def test_session_and_token_do_not_cross_mounts(self, client, create_user, app_url, ws_url):
        # A personal access token is for /api/v1/ only, and the session for /api/ only.
        assert client.get(app_url("customers/")).status_code in (401, 403)
        assert _browser(create_user).get(ws_url("customers/")).status_code in (401, 403)
        assert APIClient().get(app_url("customers/")).status_code in (401, 403)

    def test_roles_match_the_public_api(self, make_user, app_url, workspace):
        member, _ = make_user(MEMBER, workspace=workspace)
        guest, _ = make_user(GUEST, workspace=workspace)
        outsider = User.objects.create(email=f"{uuid4().hex[:8]}@x.com", username=uuid4().hex[:12])
        customer = Customer.objects.create(workspace=workspace, name="Acme")
        member_browser = _browser(member)
        assert member_browser.get(app_url("customers/")).status_code == 200
        assert member_browser.post(app_url("customers/"), {"name": "ByMember"}, format="json").status_code == 201
        assert member_browser.get(app_url("customer-properties/")).status_code == 200
        res = member_browser.post(
            app_url("customer-properties/"), {"display_name": "X", "property_type": "TEXT"}, format="json"
        )
        assert res.status_code == 403
        for user in (guest, outsider):
            browser = _browser(user)
            assert browser.get(app_url("customers/")).status_code == 403
            assert browser.get(app_url(f"customers/{customer.id}/")).status_code == 403
            assert browser.get(app_url("customer-properties/")).status_code == 403

    def test_bot_member_uses_the_public_api_like_a_member(self, make_user, ws_url, workspace, create_bot_user):
        from plane.db.models.api import APIToken

        WorkspaceMember.objects.create(workspace=workspace, member=create_bot_user, role=MEMBER)
        token = APIToken.objects.create(user=create_bot_user, label="bot", token=f"tok-{uuid4().hex}")
        bot = APIClient()
        bot.credentials(HTTP_X_API_KEY=token.token)
        res = bot.post(ws_url("customers/"), {"name": "From a bot"}, format="json")
        assert res.status_code == 201
        assert bot.get(ws_url("customers/"), {"order_by": "-created_at"}).data["results"][0]["id"] == res.data["id"]
        assert (
            bot.post(
                ws_url("customer-properties/"), {"display_name": "X", "property_type": "TEXT"}, format="json"
            ).status_code
            == 403
        )
        # Not a project member, so it cannot turn a request into a work item.
        req = CustomerRequest.objects.create(workspace=workspace, customer_id=res.data["id"], name="R")
        project = Project.objects.create(name="P", identifier="PP", workspace=workspace)
        url = ws_url(f"customers/{res.data['id']}/requests/{req.id}/convert/")
        assert bot.post(url, {"project_id": str(project.id)}, format="json").status_code == 403
        ProjectMember.objects.create(project=project, member=create_bot_user, role=MEMBER, is_active=True)
        with (
            mock.patch("plane.nexus.views.customer.issue_activity"),
            mock.patch("plane.nexus.views.customer.model_activity"),
        ):
            assert bot.post(url, {"project_id": str(project.id)}, format="json").status_code == 201


@pytest.mark.contract
class TestReviewFindings:
    """Gaps found in review of the Customers screens' API additions."""

    def test_create_without_upsert_never_overwrites_an_existing_customer(
        self, client, create_user, workspace, ws_url, app_url
    ):
        acme = Customer.objects.create(workspace=workspace, name="Acme", email="keep@acme.test")
        for api, url in ((client, ws_url("customers/")), (_browser(create_user), app_url("customers/"))):
            res = api.post(f"{url}?upsert=false", {"name": "ACME", "email": "new@acme.test"}, format="json")
            assert res.status_code == 400 and res.data["code"] == "CUSTOMER_NAME_EXISTS", res.data
        acme.refresh_from_db()
        assert acme.email == "keep@acme.test"
        Customer.objects.filter(pk=acme.pk).update(external_source="crm", external_id="1")
        res = client.post(
            f"{ws_url('customers/')}?upsert=false",
            {"name": "Other", "external_source": "crm", "external_id": "1"},
            format="json",
        )
        assert res.status_code == 400 and res.data["code"] == "CUSTOMER_EXTERNAL_ID_EXISTS"
        assert Customer.objects.count() == 1
        # A new name is created; the default (plane-sdk) behaviour still upserts.
        assert client.post(f"{ws_url('customers/')}?upsert=false", {"name": "Beta"}, format="json").status_code == 201
        res = client.post(ws_url("customers/"), {"name": "acme", "email": "new@acme.test"}, format="json")
        assert res.status_code == 200 and str(res.data["id"]) == str(acme.id)

    def test_work_item_filter_lists_the_customers_of_an_archived_work_item(
        self, client, make_user, ws_url, workspace, project, customers
    ):
        item = make_issue(project, "Shipped")
        CustomerWorkItem.objects.create(workspace=workspace, customer=customers[0], issue=item)
        Issue.objects.filter(pk=item.pk).update(archived_at=timezone.now())
        assert ids(client.get(ws_url("customers/"), {"work_item_id": str(item.id)})) == [str(customers[0].id)]
        # Still only for those who can view it.
        _, project_guest = make_user(MEMBER, workspace=workspace, project=project, project_role=GUEST)
        assert ids(project_guest.get(ws_url("customers/"), {"work_item_id": str(item.id)})) == []
        # And an archived work item cannot be linked.
        res = client.post(ws_url(f"customers/{customers[1].id}/issues/"), {"issue_ids": [str(item.id)]}, format="json")
        assert res.status_code == 400

    def test_unlink_needs_a_work_item_the_caller_can_view(self, client, make_user, ws_url, workspace, project):
        customer = Customer.objects.create(workspace=workspace, name="Acme")
        hidden = make_issue(project, "Not theirs")
        CustomerWorkItem.objects.create(workspace=workspace, customer=customer, issue=hidden)
        _, project_guest = make_user(MEMBER, workspace=workspace, project=project, project_role=GUEST)
        _, not_in_project = make_user(MEMBER, workspace=workspace)
        url = ws_url(f"customers/{customer.id}/issues/{hidden.id}/")
        for api in (project_guest, not_in_project):
            res = api.delete(url)
            assert res.status_code == 404 and res.data["code"] == "LINK_NOT_FOUND"
        assert CustomerWorkItem.objects.filter(customer=customer, issue=hidden).exists()
        assert client.delete(url).status_code == 204

    def test_convert_rejects_a_non_string_name(self, client, ws_url, project, customer_request, activity):
        url = convert_url(ws_url, customer_request)
        for body in ({"name": 123}, {"name": ["x"]}, {"description_html": {"a": 1}}):
            res = client.post(url, {"project_id": str(project.id), **body}, format="json")
            assert res.status_code == 400, (body, res.status_code)
        assert not Issue.objects.filter(project=project).exists()

    def test_convert_records_the_assignees_as_the_web_create_does(
        self, client, ws_url, project, create_user, customer_request, activity, django_capture_on_commit_callbacks
    ):
        with django_capture_on_commit_callbacks(execute=True):
            res = client.post(
                convert_url(ws_url, customer_request),
                {"project_id": str(project.id), "assignee_ids": [str(create_user.id)]},
                format="json",
            )
        assert res.status_code == 201, res.data
        issue_activity, _ = activity
        requested = json.loads(issue_activity.delay.call_args.kwargs["requested_data"])
        assert requested["assignee_ids"] == [str(create_user.id)]

    def test_property_filter_values_must_fit_the_type(self, client, ws_url, workspace, customers):
        vip = CustomerProperty.objects.create(
            workspace=workspace, name="vip", display_name="VIP", property_type="BOOLEAN"
        )
        tier = CustomerProperty.objects.create(
            workspace=workspace, name="tier", display_name="Tier", property_type="OPTION"
        )
        gold = CustomerPropertyOption.objects.create(workspace=workspace, property=tier, name="Gold")
        value(workspace, customers[0], tier, str(gold.id), gold)
        for bad in (f"{vip.id}:yes", f"{tier.id}:Gold"):
            assert client.get(ws_url("customers/"), {"property_filter": bad}).status_code == 400, bad
        # An option id in any case.
        res = client.get(ws_url("customers/"), {"property_filter": f"{tier.id}:{str(gold.id).upper()}"})
        assert ids(res) == [str(customers[0].id)]
