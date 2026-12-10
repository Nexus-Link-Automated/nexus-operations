# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Customer data (a customer's and a customer request's names) is for workspace admins. A customer request's event
carries ids only, names are looked up for workspace rules only, and the run log hides them from everyone else."""

import json

import pytest

from plane.automation import conditions, templates
from plane.automation.access import rule_access
from plane.automation.models import AutomationRun, RunStatus
from plane.chat.models import Channel, Message
from plane.db.models import Issue
from plane.nexus.models import Customer, CustomerRequest

from .conftest import ADMIN, MEMBER, make_rule

TITLE = "SSO for the Berlin office"
CUSTOMER = "Acme Logistics"


@pytest.fixture
def channel(workspace):
    return Channel.objects.create(workspace=workspace, kind="public", name="sales")


@pytest.fixture
def request_rule(admin, workspace, project, channel):
    return make_rule(
        workspace=workspace,
        owner=admin[0],
        trigger_type="customer_request_created",
        conditions={"field": "customer_request.name", "op": "contains", "value": "sso"},
        actions=[
            {
                "type": "notify",
                "config": {"channel_id": str(channel.id), "text": "{{customer.name}}: {{customer_request.name}}"},
            },
            {
                "type": "create_work_item",
                "config": {"project_id": str(project.id), "name": "Req: {{customer_request.name}}"},
            },
        ],
    )


@pytest.fixture
def request_run(request_rule, workspace, eager):
    customer = Customer.objects.create(workspace=workspace, name=CUSTOMER)
    with eager.flow():
        customer_request = CustomerRequest.objects.create(workspace=workspace, customer=customer, name=TITLE)
    run = AutomationRun.objects.get(rule=request_rule)
    assert run.status == RunStatus.SUCCEEDED, (run.error, run.action_results)
    return run, customer_request


def _text(data) -> str:
    return json.dumps(data, default=str)


@pytest.mark.contract
class TestWorkspaceRuleRun:
    def test_actions_get_the_names_but_the_run_stores_ids_only(self, request_run, channel):
        run, customer_request = request_run
        assert f"{CUSTOMER}: {TITLE}" in Message.objects.get(channel=channel).body_html
        assert Issue.objects.filter(name=f"Req: {TITLE}").exists()
        assert run.event["customer_request"] == {
            "id": str(customer_request.id),
            "customer_id": str(customer_request.customer_id),
        }
        assert TITLE not in _text(run.event) and CUSTOMER not in _text(run.event)
        # The condition held on the looked-up title, and its value was not recorded.
        assert run.conditions_matched is True
        assert run.condition_results == [
            {"field": "customer_request.name", "op": "contains", "value": "sso", "actual": None, "result": True}
        ]

    def test_member_reads_the_run_without_customer_data(self, request_run, request_rule, member, rules_url):
        run, customer_request = request_run
        listed = member[1].get(rules_url(None, f"{request_rule.id}/runs/"))
        detail = member[1].get(rules_url(None, f"{request_rule.id}/runs/{run.id}/"))
        assert listed.status_code == 200 and detail.status_code == 200
        assert [item["id"] for item in listed.data["results"]] == [str(run.id)]
        for data in (listed.data, detail.data):
            assert TITLE not in _text(data) and CUSTOMER not in _text(data)
        assert detail.data["event"]["customer_request"]["id"] == str(customer_request.id)
        assert detail.data["action_results"][1]["detail"]["work_item_id"]

    def test_member_never_sees_names_stored_by_an_older_run(self, request_run, request_rule, member, admin, rules_url):
        run, _customer_request = request_run
        # As runs were stored before events carried ids only.
        run.event["customer_request"]["name"] = TITLE
        run.event["customer"] = {"id": str(run.event["customer_request"]["customer_id"]), "name": CUSTOMER}
        run.condition_results[0]["actual"] = TITLE.lower()
        run.save(update_fields=["event", "condition_results"])
        url = rules_url(None, f"{request_rule.id}/runs/{run.id}/")
        as_member = member[1].get(url)
        assert as_member.status_code == 200
        assert TITLE not in _text(as_member.data) and CUSTOMER not in _text(as_member.data)
        assert TITLE.lower() not in _text(as_member.data)
        assert as_member.data["event"]["customer"] == {"id": run.event["customer"]["id"]}
        # A workspace admin sees what the run recorded, and the work item it made.
        as_admin = admin[1].get(url)
        assert as_admin.data["event"]["customer_request"]["name"] == TITLE
        assert as_admin.data["event"]["customer"]["name"] == CUSTOMER
        assert as_admin.data["action_results"][1]["detail"]["name"] == f"Req: {TITLE}"

    def test_admin_sees_the_ids_and_what_the_actions_made(self, request_run, request_rule, admin, rules_url):
        run, customer_request = request_run
        res = admin[1].get(rules_url(None, f"{request_rule.id}/runs/{run.id}/"))
        assert res.status_code == 200
        assert res.data["event"]["customer_request"]["id"] == str(customer_request.id)
        assert res.data["action_results"][1]["detail"]["name"] == f"Req: {TITLE}"


@pytest.mark.contract
class TestProjectRules:
    def test_project_rule_cannot_compare_the_request_title(self, admin, project, channel, rules_url):
        body = {
            "name": "Titles",
            "trigger_type": "work_item_created",
            "conditions": {"field": "customer_request.name", "op": "contains", "value": "sso"},
            "actions": [{"type": "set_priority", "config": {"priority": "high"}}],
        }
        res = admin[1].post(rules_url(project.id), body, format="json")
        assert res.status_code == 400 and "customer data" in res.data["errors"]["conditions"]
        # Grouped too.
        body["conditions"] = {"any": [{"field": "priority", "op": "eq", "value": "high"}, body["conditions"]]}
        assert admin[1].post(rules_url(project.id), body, format="json").status_code == 400
        # The customer's id is not customer data: project rules may compare it.
        body["conditions"] = {"field": "customer_request.customer_id", "op": "is_empty"}
        assert admin[1].post(rules_url(project.id), body, format="json").status_code == 201
        # A workspace rule may compare the title.
        workspace_body = {
            "name": "Titles",
            "trigger_type": "customer_request_created",
            "conditions": {"field": "customer_request.name", "op": "contains", "value": "sso"},
            "actions": [{"type": "notify", "config": {"channel_id": str(channel.id), "text": "{{customer.name}}"}}],
        }
        res = admin[1].post(rules_url(None), workspace_body, format="json")
        assert res.status_code == 201, res.data

    def test_project_rule_names_render_as_nothing(self, admin, project, workspace):
        """Chosen behaviour: the variables are accepted in a project rule's text and always render empty."""
        customer = Customer.objects.create(workspace=workspace, name=CUSTOMER)
        customer_request = CustomerRequest.objects.create(workspace=workspace, customer=customer, name=TITLE)
        event = {"kind": "customer_request.created", "customer_request": {"id": str(customer_request.id)}}
        text = "[{{customer.name}}|{{customer_request.name}}]"
        project_rule = make_rule(project, owner=admin[0])
        assert templates.render(text, templates.variables_for(project_rule, None, event)) == "[|]"
        assert conditions.snapshot(None, event, project_rule)["customer_request.name"] is None
        workspace_rule = make_rule(workspace=workspace, owner=admin[0], trigger_type="customer_request_created")
        assert templates.render(text, templates.variables_for(workspace_rule, None, event)) == f"[{CUSTOMER}|{TITLE}]"
        assert conditions.snapshot(None, event, workspace_rule)["customer_request.name"] == TITLE

    def test_project_admin_who_is_a_workspace_member_is_no_workspace_admin(self, make_user, workspace, project):
        project_admin, _ = make_user(MEMBER, workspace=workspace, project=project, project_role=ADMIN)
        workspace_admin, _ = make_user(ADMIN, workspace=workspace, project=project)
        assert rule_access(project_admin, workspace.slug, project.id).is_admin is True
        assert rule_access(project_admin, workspace.slug, project.id).is_workspace_admin is False
        assert rule_access(workspace_admin, workspace.slug, project.id).is_workspace_admin is True
        assert rule_access(workspace_admin, workspace.slug).is_workspace_admin is True
