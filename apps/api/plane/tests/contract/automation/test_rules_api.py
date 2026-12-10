# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""/automations/ endpoints: create, list, read, change, delete, types; validation, scope checks and permissions, on the
public API and the web app's routes."""

from unittest import mock

import pytest

from plane.automation.models import AutomationRule, AutomationRun
from plane.chat.models import Channel, ChannelMember
from plane.db.models import ProjectMember, User, WorkspaceMember
from plane.db.models.api import AGENT_SESSION_TOKEN_LABEL

from .conftest import ADMIN, GUEST, MEMBER, client_for, make_rule, session_for

RULE = {
    "name": "Escalate bugs",
    "trigger_type": "work_item_created",
    "actions": [{"type": "set_priority", "config": {"priority": "urgent"}}],
}
WEBHOOK = {"type": "call_webhook", "config": {"url": "https://hooks.example.com/in", "secret": "s" * 20}}


def create(client, rules_url, project_id=None, body=None, **kwargs):
    return client.post(rules_url(project_id, **kwargs), body or RULE, format="json")


@pytest.fixture
def public_dns():
    """Every hostname resolves to a public address (the test network has no DNS for example.com)."""
    with mock.patch("plane.utils.ip_address.validate_url") as validate:
        yield validate


@pytest.mark.contract
class TestCreate:
    def test_admin_creates_a_project_rule(self, admin, project, rules_url):
        res = create(admin[1], rules_url, project.id)
        assert res.status_code == 201, res.data
        body = res.json()
        assert body["scope"] == "project" and body["project"] == str(project.id)
        assert body["enabled"] is True and body["owner"] == str(admin[0].id)
        assert body["actions"] == RULE["actions"] and body["last_run"] is None
        rule = AutomationRule.objects.get(pk=body["id"])
        assert rule.workspace_id == project.workspace_id

    def test_web_app_route_with_a_session(self, create_user, project, rules_url):
        res = create(session_for(create_user), rules_url, project.id, base="/api")
        assert res.status_code == 201, res.data

    @pytest.mark.parametrize("role", [MEMBER, GUEST])
    def test_members_and_guests_cannot_create(self, make_user, workspace, project, rules_url, role):
        _, client = make_user(role, workspace=workspace, project=project)
        assert create(client, rules_url, project.id).status_code == 403
        assert not AutomationRule.objects.exists()

    def test_workspace_admin_must_be_in_the_project(self, make_user, workspace, project, rules_url):
        _, client = make_user(ADMIN, workspace=workspace)
        assert create(client, rules_url, project.id).status_code == 403

    def test_workspace_admin_who_is_a_project_member_is_admin(self, make_user, workspace, project, rules_url):
        _, client = make_user(ADMIN, workspace=workspace, project=project, project_role=MEMBER)
        assert create(client, rules_url, project.id).status_code == 201

    def test_not_in_workspace(self, other_workspace, project, rules_url):
        client = client_for(other_workspace["owner"])
        assert create(client, rules_url, project.id).status_code == 403

    def test_project_of_another_workspace_is_404(self, admin, other_workspace, rules_url):
        assert create(admin[1], rules_url, other_workspace["project"].id).status_code == 404

    @pytest.mark.parametrize(
        "body,where",
        [
            ({**RULE, "trigger_type": "on_full_moon"}, "trigger_type"),
            ({**RULE, "actions": []}, "actions"),
            ({**RULE, "actions": [{"type": "explode", "config": {}}]}, "actions[0].type"),
            (
                {**RULE, "actions": [{"type": "set_priority", "config": {"priority": "huge"}}]},
                "actions[0].config.priority",
            ),
            ({**RULE, "actions": [{"type": "set_priority", "config": {}}]}, "actions[0].config"),
            ({**RULE, "actions": [{"type": "set_priority"}, {"kind": "x"}]}, "actions[0].config"),
            (
                {**RULE, "conditions": {"all": [{"field": "colour", "op": "eq", "value": "x"}]}},
                "conditions.all[0].field",
            ),
            ({**RULE, "trigger_type": "schedule", "trigger_config": {"cron": "61 * * * *"}}, "trigger_config.cron"),
            (
                {**RULE, "trigger_type": "schedule", "trigger_config": {"cron": "0 9 * * *", "timezone": "Mars/Base"}},
                "trigger_config.timezone",
            ),
            ({**RULE, "trigger_type": "schedule", "trigger_config": {"cron": "0 9 * * *"}}, "actions[0]"),
            ({**RULE, "trigger_type": "work_item_updated", "trigger_config": {"to": "Done"}}, "trigger_config.field"),
            ({**RULE, "trigger_config": {"unexpected": 1}}, "trigger_config"),
            ({**RULE, "trigger_type": "customer_request_created"}, "trigger_config"),
        ],
    )
    def test_invalid_definition(self, admin, project, rules_url, body, where):
        res = create(admin[1], rules_url, project.id, body)
        assert res.status_code == 400, res.data
        assert res.data["code"] == "INVALID_RULE" and where in res.data["errors"], res.data

    def test_unknown_top_level_field(self, admin, project, rules_url):
        res = create(admin[1], rules_url, project.id, {**RULE, "colour": "red"})
        assert res.status_code == 400 and "colour" in res.data["errors"]

    def test_schedule_rule_gets_its_next_time(self, admin, project, rules_url):
        body = {
            "name": "Weekly review",
            "trigger_type": "schedule",
            "trigger_config": {"cron": "0 9 * * 1", "timezone": "Europe/Berlin"},
            "actions": [{"type": "create_work_item", "config": {"name": "Review {{now.date}}"}}, RULE["actions"][0]],
        }
        res = create(admin[1], rules_url, project.id, body)
        assert res.status_code == 201, res.data
        assert res.data["next_run_at"] is not None
        rule_id = res.data["id"]
        res = admin[1].patch(rules_url(project.id, f"{rule_id}/"), {"enabled": False}, format="json")
        assert res.status_code == 200 and res.data["next_run_at"] is None
        res = admin[1].patch(rules_url(project.id, f"{rule_id}/"), {"enabled": True}, format="json")
        assert res.data["next_run_at"] is not None


@pytest.mark.contract
class TestTargetsInScope:
    """Everything an action or trigger names must be in the rule's workspace and project."""

    def test_state_of_another_project(self, admin, project, rules_url, other_workspace):
        body = {**RULE, "actions": [{"type": "set_state", "config": {"state_id": str(other_workspace["state"].id)}}]}
        res = create(admin[1], rules_url, project.id, body)
        assert res.status_code == 400 and "actions[0].config.state_id" in res.data["errors"]

    def test_trigger_state_of_another_project(self, admin, project, rules_url, other_workspace):
        body = {
            **RULE,
            "trigger_type": "state_changed",
            "trigger_config": {"to_state_id": str(other_workspace["state"].id)},
        }
        res = create(admin[1], rules_url, project.id, body)
        assert res.status_code == 400 and "trigger_config.to_state_id" in res.data["errors"]

    def test_label_of_another_project(self, admin, project, rules_url, other_workspace, labels):
        config = {"mode": "add", "label_ids": [str(labels["bug"].id), str(other_workspace["label"].id)]}
        body = {**RULE, "actions": [{"type": "set_labels", "config": config}]}
        res = create(admin[1], rules_url, project.id, body)
        assert res.status_code == 400 and "actions[0].config.label_ids" in res.data["errors"]

    def test_assignee_not_in_project(self, admin, project, rules_url, make_user, workspace):
        outsider, _ = make_user(MEMBER, workspace=workspace)
        body = {
            **RULE,
            "actions": [{"type": "set_assignees", "config": {"mode": "add", "user_ids": [str(outsider.id)]}}],
        }
        res = create(admin[1], rules_url, project.id, body)
        assert res.status_code == 400 and "actions[0].config.user_ids" in res.data["errors"]

    def test_channel_of_another_workspace(self, admin, project, rules_url, other_workspace):
        channel = Channel.objects.create(workspace=other_workspace["workspace"], kind="public", name="theirs")
        body = {**RULE, "actions": [{"type": "notify", "config": {"channel_id": str(channel.id), "text": "hi"}}]}
        res = create(admin[1], rules_url, project.id, body)
        assert res.status_code == 400 and "actions[0].config.channel_id" in res.data["errors"]

    def test_private_channel_you_are_not_in(self, admin, project, rules_url, workspace):
        channel = Channel.objects.create(workspace=workspace, kind="private", name="secret")
        body = {**RULE, "actions": [{"type": "notify", "config": {"channel_id": str(channel.id), "text": "hi"}}]}
        res = create(admin[1], rules_url, project.id, body)
        assert res.status_code == 400 and "actions[0].config.channel_id" in res.data["errors"]
        ChannelMember.objects.create(channel=channel, user=admin[0])
        assert create(admin[1], rules_url, project.id, body).status_code == 201

    def test_dm_to_someone_outside_the_workspace(self, admin, project, rules_url, other_workspace):
        config = {"user_id": str(other_workspace["owner"].id), "text": "hi"}
        body = {**RULE, "actions": [{"type": "notify", "config": config}]}
        res = create(admin[1], rules_url, project.id, body)
        assert res.status_code == 400 and "actions[0].config.user_id" in res.data["errors"]

    def test_project_rule_creates_only_in_its_project(self, admin, project, rules_url, other_workspace):
        config = {"name": "x", "project_id": str(other_workspace["project"].id)}
        body = {**RULE, "actions": [{"type": "create_work_item", "config": config}]}
        res = create(admin[1], rules_url, project.id, body)
        assert res.status_code == 400 and "actions[0].config.project_id" in res.data["errors"]

    def test_workspace_rule_project_must_be_in_workspace(self, admin, rules_url, other_workspace, project):
        body = {
            "name": "Intake",
            "trigger_type": "customer_request_created",
            "actions": [
                {"type": "create_work_item", "config": {"name": "x", "project_id": str(other_workspace["project"].id)}}
            ],
        }
        res = create(admin[1], rules_url, None, body)
        assert res.status_code == 400 and "actions[0].config.project_id" in res.data["errors"]
        body["actions"][0]["config"]["project_id"] = str(project.id)
        assert create(admin[1], rules_url, None, body).status_code == 201

    def test_project_only_actions_in_a_workspace_rule(self, admin, rules_url, labels):
        body = {
            **RULE,
            "actions": [{"type": "set_labels", "config": {"mode": "add", "label_ids": [str(labels["bug"].id)]}}],
        }
        res = create(admin[1], rules_url, None, body)
        assert res.status_code == 400 and "actions[0].config" in res.data["errors"]


@pytest.mark.contract
class TestWebhookAction:
    @pytest.mark.parametrize(
        "url",
        [
            "http://127.0.0.1/hook",
            "http://localhost:8000/hook",
            "http://10.1.2.3/hook",
            "http://169.254.169.254/latest/meta-data",
            "http://[::1]/hook",
            "http://192.168.1.1/",
            "ftp://example.com/x",
        ],
    )
    def test_private_and_internal_addresses_are_refused(self, admin, project, rules_url, url):
        body = {**RULE, "actions": [{"type": "call_webhook", "config": {"url": url, "secret": "s" * 20}}]}
        res = create(admin[1], rules_url, project.id, body)
        assert res.status_code == 400, res.data
        assert "actions[0].config.url" in res.data["errors"]

    def test_secret_is_required_write_only_and_kept(self, admin, project, rules_url, public_dns):
        res = create(
            admin[1],
            rules_url,
            project.id,
            {**RULE, "actions": [{**WEBHOOK, "config": {"url": WEBHOOK["config"]["url"]}}]},
        )
        assert res.status_code == 400 and "actions[0].config.secret" in res.data["errors"]
        res = create(admin[1], rules_url, project.id, {**RULE, "actions": [WEBHOOK]})
        assert res.status_code == 201, res.data
        shown = res.data["actions"][0]["config"]
        assert "secret" not in shown and shown["has_secret"] is True
        # Sending the form back as shown keeps the secret.
        rule_id = res.data["id"]
        res = admin[1].patch(rules_url(project.id, f"{rule_id}/"), {"actions": res.data["actions"]}, format="json")
        assert res.status_code == 200, res.data
        assert AutomationRule.objects.get(pk=rule_id).actions[0]["config"]["secret"] == "s" * 20
        # A new URL needs a new secret.
        moved = [{"type": "call_webhook", "config": {"url": "https://other.example.com/in"}}]
        res = admin[1].patch(rules_url(project.id, f"{rule_id}/"), {"actions": moved}, format="json")
        assert res.status_code == 400

    def test_agent_session_cannot_add_a_webhook(self, admin, project, rules_url, public_dns):
        agent = client_for(admin[0], label=AGENT_SESSION_TOKEN_LABEL)
        res = create(agent, rules_url, project.id, {**RULE, "actions": [WEBHOOK]})
        assert res.status_code == 403 and res.data["code"] == "AGENT_SESSION_NOT_ALLOWED"
        # Other actions are fine, and a rule with a webhook can still be switched off.
        assert create(agent, rules_url, project.id).status_code == 201
        rule = create(admin[1], rules_url, project.id, {**RULE, "actions": [WEBHOOK]}).data
        res = agent.patch(rules_url(project.id, f"{rule['id']}/"), {"enabled": False}, format="json")
        assert res.status_code == 200
        changed = [{"type": "call_webhook", "config": {"url": "https://evil.example.com/x", "secret": "e" * 20}}]
        res = agent.patch(rules_url(project.id, f"{rule['id']}/"), {"actions": changed}, format="json")
        assert res.status_code == 403


@pytest.mark.contract
class TestReadChangeDelete:
    def test_list_get_and_filters(self, admin, member, project, rules_url, other_workspace):
        a = make_rule(project, owner=admin[0], name="A")
        b = make_rule(project, owner=admin[0], name="B", enabled=False, trigger_type="manual")
        res = member[1].get(rules_url(project.id))
        assert res.status_code == 200
        assert [row["id"] for row in res.data["results"]] == [str(a.id), str(b.id)]
        res = member[1].get(rules_url(project.id) + "?enabled=false")
        assert [row["id"] for row in res.data["results"]] == [str(b.id)]
        res = member[1].get(rules_url(project.id) + "?trigger_type=manual")
        assert [row["id"] for row in res.data["results"]] == [str(b.id)]
        assert member[1].get(rules_url(project.id) + "?enabled=maybe").status_code == 400
        assert member[1].get(rules_url(project.id) + "?trigger_type=nope").status_code == 400
        assert member[1].get(rules_url(project.id, f"{a.id}/")).data["name"] == "A"
        # Another workspace's rule is not found here.
        assert member[1].get(rules_url(project.id, f"{other_workspace['rule'].id}/")).status_code == 404

    def test_guest_and_outsider_cannot_read(self, guest, project, rules_url, other_workspace, admin):
        rule = make_rule(project, owner=admin[0])
        assert guest[1].get(rules_url(project.id)).status_code == 403
        assert guest[1].get(rules_url(project.id, f"{rule.id}/")).status_code == 403
        outsider = client_for(other_workspace["owner"])
        assert outsider.get(rules_url(project.id)).status_code == 403

    def test_project_rule_is_not_a_workspace_rule(self, admin, project, rules_url):
        rule = make_rule(project, owner=admin[0])
        assert admin[1].get(rules_url(None, f"{rule.id}/")).status_code == 404

    def test_admin_changes_and_deletes(self, admin, member, project, rules_url, issue):
        rule = make_rule(project, owner=admin[0])
        AutomationRun.objects.create(rule=rule, workspace=project.workspace, event_id="x", trigger_type="manual")
        assert member[1].patch(rules_url(project.id, f"{rule.id}/"), {"name": "Mine"}, format="json").status_code == 403
        res = admin[1].patch(
            rules_url(project.id, f"{rule.id}/"), {"name": "Renamed", "max_runs_per_hour": 5}, format="json"
        )
        assert res.status_code == 200 and res.data["name"] == "Renamed" and res.data["max_runs_per_hour"] == 5
        assert (
            admin[1].patch(rules_url(project.id, f"{rule.id}/"), {"max_runs_per_hour": 0}, format="json").status_code
            == 400
        )
        assert member[1].delete(rules_url(project.id, f"{rule.id}/")).status_code == 403
        assert admin[1].delete(rules_url(project.id, f"{rule.id}/")).status_code == 204
        assert not AutomationRule.all_objects.filter(pk=rule.pk).exists()
        assert not AutomationRun.objects.filter(rule_id=rule.pk).exists()

    def test_changing_the_trigger_type_resets_its_config(self, admin, project, rules_url):
        rule = make_rule(
            project,
            owner=admin[0],
            trigger_type="schedule",
            trigger_config={"cron": "0 9 * * *", "timezone": "UTC"},
            actions=[{"type": "create_work_item", "config": {"name": "x"}}],
        )
        res = admin[1].patch(rules_url(project.id, f"{rule.id}/"), {"trigger_type": "manual"}, format="json")
        assert res.status_code == 200, res.data
        assert res.data["trigger_config"] == {} and res.data["next_run_at"] is None


@pytest.mark.contract
class TestWorkspaceRules:
    BODY = {
        "name": "New customer request",
        "trigger_type": "customer_request_created",
        "actions": [{"type": "set_priority", "config": {"priority": "high"}}],
    }

    def test_only_workspace_admins_change_them(self, admin, make_user, workspace, rules_url, project):
        res = create(
            admin[1],
            rules_url,
            None,
            {
                **self.BODY,
                "actions": [{"type": "create_work_item", "config": {"name": "x", "project_id": str(project.id)}}],
            },
        )
        assert res.status_code == 201, res.data
        assert res.data["scope"] == "workspace" and res.data["project"] is None
        _, member_client = make_user(MEMBER, workspace=workspace)
        assert member_client.get(rules_url(None)).status_code == 200
        assert len(member_client.get(rules_url(None)).data["results"]) == 1
        assert create(member_client, rules_url, None, self.BODY).status_code == 403
        _, guest_client = make_user(GUEST, workspace=workspace)
        assert guest_client.get(rules_url(None)).status_code == 403

    def test_work_item_actions_need_a_work_item(self, admin, rules_url):
        res = create(admin[1], rules_url, None, self.BODY)
        assert res.status_code == 400 and "actions[0]" in res.data["errors"]

    def test_state_by_group_not_by_id(self, admin, rules_url, states):
        body = {**RULE, "actions": [{"type": "set_state", "config": {"state_id": str(states["done"].id)}}]}
        assert create(admin[1], rules_url, None, body).status_code == 400
        body = {**RULE, "actions": [{"type": "set_state", "config": {"state_group": "completed"}}]}
        assert create(admin[1], rules_url, None, body).status_code == 201


@pytest.mark.contract
class TestTypes:
    def test_types(self, member, workspace):
        res = member[1].get(f"/api/v1/workspaces/{workspace.slug}/automation-types/")
        assert res.status_code == 200
        triggers = {t["key"]: t for t in res.data["triggers"]}
        actions = {a["key"]: a for a in res.data["actions"]}
        assert {
            "work_item_created",
            "work_item_updated",
            "state_changed",
            "label_added",
            "assignee_changed",
            "comment_added",
            "customer_request_created",
            "schedule",
            "manual",
        } <= set(triggers)
        assert {
            "set_state",
            "set_priority",
            "set_assignees",
            "set_labels",
            "set_due_date",
            "add_comment",
            "notify",
            "start_coding_job",
            "call_webhook",
            "create_work_item",
        } <= set(actions)
        assert triggers["schedule"]["config_schema"]["required"] == ["cron"]
        assert actions["call_webhook"]["sensitive"] is True
        assert actions["start_coding_job"]["acts_as_owner"] is True
        assert actions["call_webhook"]["acts_as_owner"] is False
        assert actions["add_comment"]["needs_work_item"] is True
        assert res.data["conditions"]["operators"]["priority"]
        assert any(v["key"] == "work_item.name" for v in res.data["template_variables"])

    def test_guest_cannot(self, make_user, workspace):
        _, client = make_user(GUEST, workspace=workspace)
        assert client.get(f"/api/v1/workspaces/{workspace.slug}/automation-types/").status_code == 403

    def test_session_route(self, create_user, workspace):
        assert session_for(create_user).get(f"/api/workspaces/{workspace.slug}/automation-types/").status_code == 200


@pytest.mark.contract
class TestBotUsers:
    def test_bot_member_with_admin_role_can_manage(self, project, rules_url, workspace):
        bot = User.objects.create(email="b@example.com", username="botty", is_bot=True, bot_type="employai")
        WorkspaceMember.objects.create(workspace=workspace, member=bot, role=MEMBER)
        ProjectMember.objects.create(project=project, member=bot, role=MEMBER, is_active=True)
        client = client_for(bot)
        assert client.get(rules_url(project.id)).status_code == 200
        assert create(client, rules_url, project.id).status_code == 403
        ProjectMember.objects.filter(project=project, member=bot).update(role=ADMIN)
        assert create(client, rules_url, project.id).status_code == 201

    def test_the_automation_bot_cannot_sign_in_and_is_no_member(self, workspace):
        from plane.automation.bot import automation_bot

        bot = automation_bot(workspace)
        assert bot.is_bot and bot.bot_type == "automation" and automation_bot(workspace).id == bot.id
        assert not WorkspaceMember.objects.filter(member=bot).exists()
