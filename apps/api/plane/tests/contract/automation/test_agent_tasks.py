# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""The run_agent_task action: its config, whose rights the agent works with, the limits, the agent bridge (a fake of
its internal endpoint) and its report through the agent-replies endpoint, where the answer goes, and the recipes."""

import json
from datetime import timedelta
from unittest import mock
from uuid import uuid4

import pytest
import requests
from django.utils import timezone

from plane.automation import agent_task, engine, tasks
from plane.automation.bot import automation_bot
from plane.automation.models import AgentTaskStatus, AutomationAgentTask, AutomationRule, RunStatus
from plane.chat.models import Channel, ChannelMember, Message
from plane.db.models import IssueComment, ProjectMember, WorkspaceMember
from plane.license.models import AgentDefinition

from .conftest import ADMIN, GUEST, client_for, make_rule

BRIDGE = "http://agent-bridge.test:3400"
SECRET = "bridge-secret-for-tests"
REPLIES_URL = "/api/internal/chat/agent-replies/"


@pytest.fixture(autouse=True)
def bridge_settings(settings):
    settings.AGENT_BRIDGE_INTERNAL_URL = BRIDGE
    settings.AGENT_BRIDGE_SECRET = SECRET
    settings.AUTOMATION_AGENT_TASKS_PER_WORKSPACE = 3
    settings.AUTOMATION_AGENT_TASKS_PER_RULE = 1


class FakeBridge:
    """`requests.post` to the bridge's internal endpoint: records each session and answers `status` (or raises
    `error`). `statuses` answers the next calls in turn."""

    def __init__(self):
        self.calls = []
        self.status = 202
        self.statuses = []
        self.error = None

    def __call__(self, url, data=None, headers=None, **kwargs):
        self.calls.append({"url": url, "headers": headers, "body": json.loads(data), **kwargs})
        if self.error:
            raise self.error
        response = mock.Mock()
        response.status_code = self.statuses.pop(0) if self.statuses else self.status
        return response

    @property
    def last(self):
        return self.calls[-1]["body"]


@pytest.fixture
def bridge():
    fake = FakeBridge()
    with mock.patch.object(agent_task.requests, "post", fake):
        yield fake


@pytest.fixture
def started(bridge):
    """The start task, run at once on `.delay`; a delayed retry (`apply_async`) is recorded, not run."""
    later = []
    with (
        mock.patch.object(tasks.start_agent_task, "delay", side_effect=lambda task_id: agent_task.start(task_id)),
        mock.patch.object(
            tasks.start_agent_task, "apply_async", side_effect=lambda args, countdown: later.append((args, countdown))
        ),
    ):
        yield later


@pytest.fixture
def agent(db):
    return AgentDefinition.objects.create(
        name="Maia", slug=f"maia-{uuid4().hex[:6]}", adapter="claude", is_enabled=True
    )


@pytest.fixture
def channel(workspace, create_user):
    channel = Channel.objects.create(workspace=workspace, kind="public", name="ops")
    ChannelMember.objects.create(channel=channel, user=create_user)
    return channel


def task_action(agent, output="channel", channel=None, **config):
    action_config = {"agent_id": str(agent.id), "prompt": "Summarise {{project.name}}", "permission_level": "read_only"}
    action_config["output"] = output
    if channel is not None:
        action_config["channel_id"] = str(channel.id)
    action_config.update(config)
    return {"type": "run_agent_task", "config": action_config}


def run_manually(rule, user, eager, issue=None):
    with eager.flow():
        run = engine.start_manual(rule, user, issue)
    run.refresh_from_db()
    return run


@pytest.fixture
def commit(django_capture_on_commit_callbacks):
    """`with commit():` runs what is queued on commit (and what that queues) at the end of the block."""
    return lambda: django_capture_on_commit_callbacks(execute=True)


@pytest.fixture
def report(api_client, commit):
    """The bridge's report of a session, to the agent-replies endpoint, with what it queues on commit run."""

    def send(session_id, **body):
        with commit():
            return api_client.post(
                REPLIES_URL, {"run_id": session_id, **body}, format="json", HTTP_X_AGENT_BRIDGE_SECRET=SECRET
            )

    return send


def the_task(run):
    return AutomationAgentTask.objects.get(run=run)


# --------------------------------------------------------------------------- config


@pytest.mark.contract
class TestConfig:
    def create(self, client, rules_url, project, actions, trigger="manual", **extra):
        body = {"name": "Agent", "trigger_type": trigger, "actions": actions, **extra}
        return client.post(rules_url(project.id), body, format="json")

    def test_a_valid_rule_stores_the_default_time_limit(self, admin, project, rules_url, agent, channel):
        res = self.create(admin[1], rules_url, project, [task_action(agent, channel=channel)])
        assert res.status_code == 201, res.data
        config = res.data["actions"][0]["config"]
        assert config["max_minutes"] == agent_task.DEFAULT_MAX_MINUTES and config["output"] == "channel"

    @pytest.mark.parametrize(
        "change, place",
        [
            ({"permission_level": "yolo"}, "permission_level"),
            ({"permission_level": "ask_all"}, "permission_level"),
            ({"output": "email"}, "output"),
            ({"max_minutes": 0}, "max_minutes"),
            ({"max_minutes": 61}, "max_minutes"),
            ({"prompt": ""}, "prompt"),
            ({"agent_id": "not-a-uuid"}, "agent_id"),
            ({"extra": 1}, ""),
        ],
    )
    def test_the_schema_is_enforced(self, admin, project, rules_url, agent, channel, change, place):
        res = self.create(admin[1], rules_url, project, [task_action(agent, channel=channel, **change)])
        assert res.status_code == 400
        key = "actions[0].config" + (f".{place}" if place else "")
        assert key in res.data["errors"], res.data

    def test_unknown_or_disabled_agent(self, admin, project, rules_url, agent, channel):
        res = self.create(admin[1], rules_url, project, [task_action(agent, channel=channel, agent_id=str(uuid4()))])
        assert res.data["errors"]["actions[0].config.agent_id"] == "Not an enabled agent."
        AgentDefinition.objects.filter(pk=agent.pk).update(is_enabled=False)
        res = self.create(admin[1], rules_url, project, [task_action(agent, channel=channel)])
        assert "actions[0].config.agent_id" in res.data["errors"]

    def test_a_channel_output_needs_a_channel_the_saver_is_in(self, admin, project, rules_url, agent, workspace):
        res = self.create(admin[1], rules_url, project, [task_action(agent)])
        assert res.data["errors"]["actions[0].config.channel_id"] == "Choose the channel to post in."
        elsewhere = Channel.objects.create(workspace=workspace, kind="public", name="not-mine")
        res = self.create(admin[1], rules_url, project, [task_action(agent, channel=elsewhere)])
        assert "channel you are in" in res.data["errors"]["actions[0].config.channel_id"]
        archived = Channel.objects.create(workspace=workspace, kind="public", name="old", archived_at=timezone.now())
        ChannelMember.objects.create(channel=archived, user=admin[0])
        res = self.create(admin[1], rules_url, project, [task_action(agent, channel=archived)])
        assert res.data["errors"]["actions[0].config.channel_id"] == "Not an open channel of this workspace."

    def test_a_channel_of_another_workspace_is_refused(self, admin, project, rules_url, agent, other_workspace):
        theirs = Channel.objects.create(workspace=other_workspace["workspace"], kind="public", name="theirs")
        ChannelMember.objects.create(channel=theirs, user=admin[0])
        res = self.create(admin[1], rules_url, project, [task_action(agent, channel=theirs)])
        assert res.data["errors"]["actions[0].config.channel_id"] == "Not an open channel of this workspace."

    def test_a_channel_id_is_dropped_for_other_outputs(self, admin, project, rules_url, agent, channel):
        res = self.create(admin[1], rules_url, project, [task_action(agent, output="owner_dm", channel=channel)])
        assert res.status_code == 201, res.data
        assert "channel_id" not in res.data["actions"][0]["config"]

    def test_a_comment_needs_a_work_item(self, admin, project, rules_url, agent):
        res = self.create(
            admin[1],
            rules_url,
            project,
            [task_action(agent, output="work_item_comment")],
            trigger="schedule",
            trigger_config={"cron": "0 8 * * 1-5"},
        )
        assert "needs a work item" in res.data["errors"]["actions[0]"]
        res = self.create(
            admin[1], rules_url, project, [task_action(agent, output="work_item_comment")], trigger="work_item_created"
        )
        assert res.status_code == 201, res.data

    def test_the_types_describe_it(self, admin, workspace, agent):
        res = admin[1].get(f"/api/v1/workspaces/{workspace.slug}/automation-types/")
        action = next(item for item in res.data["actions"] if item["key"] == "run_agent_task")
        assert action["acts_as_owner"] is True and action["sensitive"] is False
        assert action["needs_work_item_when"] == {"output": "work_item_comment"}
        assert action["config_schema"]["properties"]["permission_level"]["enum"] == ["read_only", "ask_writes"]
        assert {"key": "project.identifier", "description": mock.ANY} in res.data["template_variables"]
        assert res.data["agents"] == [{"id": str(agent.id), "name": "Maia", "slug": agent.slug, "adapter": "claude"}]


# --------------------------------------------------------------------------- rights


@pytest.mark.contract
class TestRights:
    def test_a_member_cannot_run_it_by_hand_but_the_owner_and_admins_can(
        self, admin, member, make_user, workspace, project, rules_url, agent, channel, bridge, started
    ):
        rule = make_rule(project, owner=admin[0], trigger_type="manual", actions=[task_action(agent, channel=channel)])
        url = rules_url(project.id, f"{rule.id}/run/")
        res = member[1].post(url, {}, format="json")
        assert res.status_code == 403 and res.data["code"] == "RULE_RUN_NOT_ALLOWED"
        # Dry runs stay open to members.
        assert member[1].post(rules_url(project.id, f"{rule.id}/test/"), {}, format="json").status_code == 200
        assert admin[1].post(url, {}, format="json").status_code == 202
        other_admin, client = make_user(ADMIN, workspace=workspace, project=project)
        assert client.post(url, {}, format="json").status_code == 202

    def test_whoever_changes_the_prompt_becomes_the_owner(
        self, admin, make_user, workspace, project, rules_url, agent, channel
    ):
        rule = make_rule(project, owner=admin[0], trigger_type="manual", actions=[task_action(agent, channel=channel)])
        editor, client = make_user(ADMIN, workspace=workspace, project=project)
        url = rules_url(project.id, f"{rule.id}/")
        assert client.patch(url, {"name": "Renamed"}, format="json").status_code == 200
        rule.refresh_from_db()
        assert rule.owner_id == admin[0].id
        # The editor isn't in the channel the answer goes to: as its new owner, they could not keep it.
        changed = [task_action(agent, channel=channel, prompt="Something else")]
        res = client.patch(url, {"actions": changed}, format="json")
        assert res.status_code == 400 and "channel you are in" in res.data["errors"]["actions[0].config.channel_id"]
        ChannelMember.objects.create(channel=channel, user=editor)
        res = client.patch(url, {"actions": changed}, format="json")
        assert res.status_code == 200, res.data
        rule.refresh_from_db()
        assert rule.owner_id == editor.id

    def test_only_someone_who_can_run_agents_can_add_it(self, make_user, workspace, project, rules_url, agent):
        # A project admin who is only a guest of the workspace may not run agents.
        guest_admin, client = make_user(GUEST, workspace=workspace)
        ProjectMember.objects.create(project=project, member=guest_admin, role=ADMIN, is_active=True)
        res = client.post(
            rules_url(project.id),
            {"name": "A", "trigger_type": "manual", "actions": [task_action(agent, output="owner_dm")]},
            format="json",
        )
        assert res.status_code in (400, 403)
        if res.status_code == 400:
            assert "the agent runs as you" in res.data["errors"]["actions[0].config"]

    def test_an_owner_demoted_to_guest_is_refused_at_run_time(self, admin, project, workspace, agent, channel, eager):
        rule = make_rule(project, owner=admin[0], trigger_type="manual", actions=[task_action(agent, channel=channel)])
        WorkspaceMember.objects.filter(workspace=workspace, member=admin[0]).update(role=GUEST)
        run = run_manually(rule, admin[0], eager)
        assert run.status == RunStatus.FAILED
        assert "can no longer run agents" in run.action_results[0]["error"]
        assert not AutomationAgentTask.objects.exists()

    def test_an_owner_removed_from_the_project_is_refused(self, admin, project, agent, eager):
        rule = make_rule(
            project, owner=admin[0], trigger_type="manual", actions=[task_action(agent, output="owner_dm")]
        )
        ProjectMember.objects.filter(project=project, member=admin[0]).update(is_active=False)
        run = run_manually(rule, admin[0], eager)
        assert run.status == RunStatus.FAILED and "not a member of the project" in run.action_results[0]["error"]

    def test_an_owner_who_left_the_channel_is_refused(self, admin, project, agent, channel, eager):
        rule = make_rule(project, owner=admin[0], trigger_type="manual", actions=[task_action(agent, channel=channel)])
        ChannelMember.objects.filter(channel=channel, user=admin[0]).delete()
        run = run_manually(rule, admin[0], eager)
        assert run.status == RunStatus.FAILED and "no longer in the channel" in run.action_results[0]["error"]

    def test_a_disabled_agent_fails_the_run(self, admin, project, agent, channel, eager):
        rule = make_rule(project, owner=admin[0], trigger_type="manual", actions=[task_action(agent, channel=channel)])
        AgentDefinition.objects.filter(pk=agent.pk).update(is_enabled=False)
        run = run_manually(rule, admin[0], eager)
        assert run.status == RunStatus.FAILED and "disabled" in run.action_results[0]["error"]

    def test_the_budget_hook_can_refuse(self, admin, project, agent, channel, eager):
        rule = make_rule(project, owner=admin[0], trigger_type="manual", actions=[task_action(agent, channel=channel)])
        with mock.patch.object(agent_task, "check_agent_budget", return_value="The monthly agent budget is spent."):
            run = run_manually(rule, admin[0], eager)
        assert run.status == RunStatus.FAILED
        assert run.action_results[0]["error"] == "The monthly agent budget is spent. (AGENT_BUDGET_EXCEEDED)"
        assert agent_task.check_agent_budget(admin[0], project.workspace) is None  # allows everything today

    def test_an_agent_session_may_add_it(self, admin, project, rules_url, agent):
        from plane.db.models.api import AGENT_SESSION_TOKEN_LABEL

        client = client_for(admin[0], label=AGENT_SESSION_TOKEN_LABEL)
        res = client.post(
            rules_url(project.id),
            {"name": "A", "trigger_type": "manual", "actions": [task_action(agent, output="owner_dm")]},
            format="json",
        )
        assert res.status_code == 201, res.data


# --------------------------------------------------------------------------- the bridge


@pytest.mark.contract
class TestBridge:
    def test_the_session_runs_as_the_owner_after_the_run_is_saved(
        self, admin, project, agent, channel, issue, bridge, started, eager
    ):
        actions = [task_action(agent, channel=channel, prompt="Look at {{work_item.key}}", max_minutes=5)]
        rule = make_rule(project, owner=admin[0], trigger_type="manual", actions=actions)
        run = run_manually(rule, admin[0], eager, issue)
        assert run.status == RunStatus.WAITING and run.finished_at is None
        task = the_task(run)
        assert task.status == AgentTaskStatus.RUNNING and task.attempts == 1 and len(task.session_id) == 32
        body = bridge.last
        assert bridge.calls[0]["url"] == f"{BRIDGE}/internal/channel-sessions"
        assert bridge.calls[0]["headers"]["X-Agent-Bridge-Secret"] == SECRET
        assert body["run_id"] == task.session_id and body["user_id"] == str(admin[0].id)
        assert body["agent_id"] == str(agent.id) and body["workspace_slug"] == project.workspace.slug
        assert body["permission_level"] == "ask_writes" and body["timeout_ms"] == 5 * 60_000
        assert "Look at APP-1" in body["prompt"] and "unattended" in body["prompt"]
        assert "You can only read" in body["prompt"] and "#ops" in body["prompt"]
        detail = run.action_results[0]["detail"]
        assert detail["agent_task_id"] == str(task.id) and detail["pending"] is True
        assert detail["status"] == "running" and detail["session_id"] == task.session_id

    def test_a_busy_bridge_is_tried_again_with_growing_delays_then_given_up(
        self, admin, project, agent, channel, bridge, started, eager, commit
    ):
        bridge.status = 429
        rule = make_rule(project, owner=admin[0], trigger_type="manual", actions=[task_action(agent, channel=channel)])
        run = run_manually(rule, admin[0], eager)
        task = the_task(run)
        assert task.status == AgentTaskStatus.QUEUED and task.session_id is None and "Retrying" in task.error
        for expected in (60, 120):
            args, countdown = started[-1]
            assert countdown == expected // 2
            with commit():
                agent_task.start(args[0])
            assert started[-1][1] == expected
        args, _ = started[-1]
        with commit():
            agent_task.start(args[0])
        task.refresh_from_db()
        run.refresh_from_db()
        assert task.status == AgentTaskStatus.FAILED and task.attempts == agent_task.START_ATTEMPTS
        assert task.error_code == "busy" and "Gave up after 4 attempts" in task.error
        assert run.status == RunStatus.FAILED and run.action_results[0]["status"] == "failed"
        # The channel waiting for the answer hears why.
        note = Message.objects.get(channel=channel)
        assert "could not answer" in note.body_html and "at capacity" in note.body_html

    def test_an_unreachable_bridge_is_retried_and_can_recover(
        self, admin, project, agent, channel, bridge, started, eager, commit
    ):
        bridge.error = requests.ConnectionError("down")
        rule = make_rule(project, owner=admin[0], trigger_type="manual", actions=[task_action(agent, channel=channel)])
        run = run_manually(rule, admin[0], eager)
        assert the_task(run).error_code == "unavailable"
        bridge.error = None
        with commit():
            agent_task.start(started[-1][0][0])
        assert the_task(run).status == AgentTaskStatus.RUNNING and the_task(run).attempts == 2

    def test_a_bridge_refusal_fails_at_once(self, admin, project, agent, channel, bridge, started, eager):
        bridge.status = 400
        rule = make_rule(project, owner=admin[0], trigger_type="manual", actions=[task_action(agent, channel=channel)])
        run = run_manually(rule, admin[0], eager)
        run.refresh_from_db()
        assert the_task(run).status == AgentTaskStatus.FAILED and not started
        assert run.status == RunStatus.FAILED

    def test_no_bridge_configured_fails_the_action(self, admin, project, agent, channel, settings, eager):
        settings.AGENT_BRIDGE_INTERNAL_URL = ""
        rule = make_rule(project, owner=admin[0], trigger_type="manual", actions=[task_action(agent, channel=channel)])
        run = run_manually(rule, admin[0], eager)
        assert run.status == RunStatus.FAILED and "not configured" in run.action_results[0]["error"]

    def test_the_owner_is_checked_again_when_the_bridge_is_asked(
        self, admin, project, workspace, agent, channel, bridge, started, eager, commit
    ):
        bridge.status = 429
        rule = make_rule(project, owner=admin[0], trigger_type="manual", actions=[task_action(agent, channel=channel)])
        run = run_manually(rule, admin[0], eager)
        WorkspaceMember.objects.filter(workspace=workspace, member=admin[0]).update(is_active=False)
        bridge.status = 202
        with commit():
            agent_task.start(started[-1][0][0])
        task = the_task(run)
        assert task.status == AgentTaskStatus.FAILED and "can no longer run agents" in task.error
        assert len(bridge.calls) == 1

    def test_a_duplicate_start_is_ignored(self, admin, project, agent, channel, bridge, started, eager):
        rule = make_rule(project, owner=admin[0], trigger_type="manual", actions=[task_action(agent, channel=channel)])
        run = run_manually(rule, admin[0], eager)
        assert agent_task.start(the_task(run).id) == "skipped"
        assert len(bridge.calls) == 1


# --------------------------------------------------------------------------- limits


@pytest.mark.contract
class TestConcurrency:
    def test_one_running_task_per_rule(self, admin, project, agent, channel, bridge, started, eager):
        rule = make_rule(project, owner=admin[0], trigger_type="manual", actions=[task_action(agent, channel=channel)])
        first = run_manually(rule, admin[0], eager)
        second = run_manually(rule, admin[0], eager)
        assert first.status == RunStatus.WAITING
        assert second.status == RunStatus.FAILED and "still running" in second.action_results[0]["error"]

    def test_the_workspace_limit_makes_a_run_wait_and_try_again(
        self, admin, project, agent, channel, bridge, started, eager, settings
    ):
        settings.AUTOMATION_AGENT_TASKS_PER_WORKSPACE = 2
        rules = [
            make_rule(project, owner=admin[0], trigger_type="manual", actions=[task_action(agent, channel=channel)])
            for _ in range(3)
        ]
        runs = [run_manually(rule, admin[0], eager) for rule in rules]
        assert [run.status for run in runs] == [RunStatus.WAITING, RunStatus.WAITING, RunStatus.QUEUED]
        assert "as many agent tasks" in runs[2].error
        # One finishes: the waiting run goes through on its retry.
        agent_task.finish_agent_session(the_task(runs[0]).session_id, {"status": "ok", "text": "done"})
        with eager.flow():
            engine.execute(runs[2].id)
        runs[2].refresh_from_db()
        assert runs[2].status == RunStatus.WAITING

    def test_queued_and_running_tasks_count(self, admin, project, agent, channel, bridge, started, eager, settings):
        settings.AUTOMATION_AGENT_TASKS_PER_RULE = 5
        settings.AUTOMATION_AGENT_TASKS_PER_WORKSPACE = 1
        bridge.status = 429  # stays queued, waiting for a retry
        rule = make_rule(project, owner=admin[0], trigger_type="manual", actions=[task_action(agent, channel=channel)])
        run_manually(rule, admin[0], eager)
        second = run_manually(rule, admin[0], eager)
        assert second.status == RunStatus.QUEUED


# --------------------------------------------------------------------------- the report and the answer


@pytest.fixture
def running(admin, project, agent, channel, bridge, started, eager):
    """running(output=..., **config) -> (run, task) of a manual rule whose agent session the bridge took."""

    def make(output="channel", issue=None, **config):
        action = task_action(agent, output=output, channel=channel if output == "channel" else None, **config)
        rule = make_rule(project, owner=admin[0], trigger_type="manual", actions=[action])
        run = run_manually(rule, admin[0], eager, issue)
        return run, the_task(run)

    return make


@pytest.mark.contract
class TestReport:
    def test_the_answer_is_posted_in_the_channel_and_the_run_succeeds(self, report, running, channel, workspace):
        run, task = running()
        res = report(task.session_id, status="ok", text="**3** new items", permission_requests=[])
        assert res.status_code == 201, res.data
        message = Message.objects.get(channel=channel)
        assert res.data["message_id"] == str(message.id)
        assert message.sender is None and message.system_event == "automation"
        assert "<strong>3</strong> new items" in message.system_data["html"] and "Maia" in message.system_data["html"]
        run.refresh_from_db()
        task.refresh_from_db()
        assert run.status == RunStatus.SUCCEEDED and run.finished_at is not None
        assert task.status == AgentTaskStatus.SUCCEEDED
        detail = run.action_results[0]["detail"]
        assert detail["pending"] is False and detail["status"] == "succeeded"
        assert detail["output_ref"]["url"] == f"/{workspace.slug}/messages/{channel.id}?message={message.id}"
        # The run log links to the answer but never holds it.
        assert "new items" not in json.dumps(run.action_results)

    def test_a_second_report_is_unknown(self, report, running):
        _, task = running()
        assert report(task.session_id, status="ok", text="one").status_code == 201
        assert report(task.session_id, status="ok", text="two").status_code == 404

    def test_an_unknown_session_and_the_secret(self, report, running, api_client):
        _, task = running()
        assert report(uuid4().hex, status="ok", text="x").status_code == 404
        res = api_client.post(REPLIES_URL, {"run_id": task.session_id, "status": "ok", "text": "x"}, format="json")
        assert res.status_code == 403

    def test_a_dm_to_the_owner(self, report, running, admin, project):
        run, task = running(output="owner_dm")
        assert report(task.session_id, status="ok", text="Yours").status_code == 201
        message = Message.objects.get(system_event="automation")
        members = set(ChannelMember.objects.filter(channel=message.channel).values_list("user_id", flat=True))
        assert message.channel.kind == "dm" and members == {admin[0].id, automation_bot(project.workspace).id}
        assert "Yours" in message.body_html

    def test_a_comment_on_the_work_item(self, report, running, issue, project, eager):
        run, task = running(output="work_item_comment", issue=issue)
        res = report(task.session_id, status="ok", text="Looks like a duplicate of APP-3")
        assert res.status_code == 201, res.data
        comment = IssueComment.objects.get(issue=issue)
        assert comment.actor == automation_bot(project.workspace)
        assert "duplicate of APP-3" in comment.comment_html and "Maia" in comment.comment_html
        run.refresh_from_db()
        assert run.action_results[0]["detail"]["output_ref"]["url"] == f"/{project.workspace.slug}/browse/APP-1/"
        # The comment the agent's answer made does not set off rules (it carries the run's marker).
        assert all(event.get("automation") for event in eager.dispatched if event.get("kind") == "comment_added")

    def test_ask_writes_lists_the_refused_changes_as_proposals(self, report, running, channel):
        _, task = running(permission_level="ask_writes")
        assert "make the tool call anyway" in task.prompt
        refused = ["Update work item APP-1", "Update work item APP-1", "Add label"]
        report(task.session_id, status="ok", text="Done.", permission_requests=refused)
        html = Message.objects.get(channel=channel).system_data["html"]
        assert "Proposed changes" in html and html.count("Update work item APP-1") == 1 and "Add label" in html

    def test_read_only_does_not_list_them(self, report, running, channel):
        run, task = running()
        report(task.session_id, status="ok", text="Done.", permission_requests=["Update work item"])
        assert "Proposed" not in Message.objects.get(channel=channel).system_data["html"]
        run.refresh_from_db()
        assert run.action_results[0]["detail"]["refused_tool_calls"] == 1

    def test_a_timeout_fails_the_run_and_says_so(self, report, running, channel):
        run, task = running()
        assert report(task.session_id, status="failed", error="timeout").status_code == 409
        task.refresh_from_db()
        run.refresh_from_db()
        assert task.status == AgentTaskStatus.TIMED_OUT and run.status == RunStatus.FAILED
        assert run.error == "Action 1 (run_agent_task) failed." and "ran out of time" in run.action_results[0]["error"]
        assert "ran out of time" in Message.objects.get(channel=channel).body_html

    def test_a_busy_outcome_is_tried_again(self, report, running, started):
        run, task = running()
        report(task.session_id, status="failed", error="busy")
        task.refresh_from_db()
        assert task.status == AgentTaskStatus.QUEUED and task.session_id is None and started

    def test_not_posted_once_the_owner_lost_their_rights(self, report, running, admin, workspace, channel):
        run, task = running()
        WorkspaceMember.objects.filter(workspace=workspace, member=admin[0]).update(role=GUEST)
        res = report(task.session_id, status="ok", text="secret findings")
        assert res.status_code == 409 and res.data["error"] == "person_unavailable"
        assert not Message.objects.filter(channel=channel).exists()
        run.refresh_from_db()
        assert run.status == RunStatus.FAILED and "can no longer run agents" in run.action_results[0]["error"]

    def test_not_posted_once_the_owner_left_the_channel(self, report, running, admin, channel):
        _, task = running()
        ChannelMember.objects.filter(channel=channel, user=admin[0]).delete()
        assert report(task.session_id, status="ok", text="x").status_code == 409
        assert not Message.objects.filter(channel=channel).exists()

    def test_the_run_history_shows_the_session(self, running, admin, project, rules_url, member):
        run, task = running()
        res = member[1].get(rules_url(project.id, f"{run.rule_id}/runs/"))
        assert res.status_code == 200
        entry = res.data["results"][0]
        assert entry["status"] == "waiting" and entry["is_finished"] is False
        assert entry["action_results"][0]["detail"]["session_id"] == task.session_id
        assert member[1].get(rules_url(project.id, f"{run.rule_id}/runs/"), {"status": "waiting"}).status_code == 200


# --------------------------------------------------------------------------- sweeps


@pytest.mark.contract
class TestExpiry:
    def test_a_session_the_bridge_never_reports_on_times_out(self, running, channel, commit):
        run, task = running()
        later = timezone.now() + timedelta(seconds=task.max_seconds + agent_task.GRACE_SECONDS + 1)
        with commit():
            assert agent_task.expire_agent_tasks(later) == 1
        task.refresh_from_db()
        run.refresh_from_db()
        assert task.status == AgentTaskStatus.TIMED_OUT and run.status == RunStatus.FAILED
        assert "never reported" in task.error

    def test_a_lost_start_is_queued_again(self, admin, project, agent, channel, bridge, eager, commit):
        rule = make_rule(project, owner=admin[0], trigger_type="manual", actions=[task_action(agent, channel=channel)])
        with mock.patch.object(tasks.start_agent_task, "delay") as lost:
            run = run_manually(rule, admin[0], eager)
        assert lost.called and the_task(run).status == AgentTaskStatus.QUEUED
        later = timezone.now() + timedelta(seconds=agent_task.LOST_START_SECONDS + 5)
        with mock.patch.object(tasks.start_agent_task, "delay", side_effect=agent_task.start), commit():
            agent_task.expire_agent_tasks(later)
        assert the_task(run).status == AgentTaskStatus.RUNNING

    def test_the_minute_task_runs_the_sweep(self, db):
        with mock.patch.object(agent_task, "expire_agent_tasks", return_value=2) as sweep:
            assert tasks.run_scheduled_automations() == 2
        sweep.assert_called_once()

    def test_a_waiting_run_is_not_executed_again(self, running):
        run, task = running()
        assert engine.execute(run.id).status == RunStatus.WAITING
        assert AutomationAgentTask.objects.count() == 1


# --------------------------------------------------------------------------- schedule, dry run, recipes


@pytest.mark.contract
class TestScheduleAndRecipes:
    def test_a_schedule_rule_starts_the_agent(self, admin, project, agent, channel, bridge, started, eager):
        rule = make_rule(
            project,
            owner=admin[0],
            trigger_type="schedule",
            trigger_config={"cron": "0 8 * * 1-5", "timezone": "UTC"},
            actions=[task_action(agent, channel=channel)],
        )
        AutomationRule.objects.filter(pk=rule.pk).update(next_run_at=timezone.now() - timedelta(minutes=1))
        with eager.flow():
            assert engine.run_due_schedules() == 1
        task = AutomationAgentTask.objects.get(rule=rule)
        assert task.status == AgentTaskStatus.RUNNING and "Summarise App" in bridge.last["prompt"]

    def test_dry_run_plans_without_starting(self, admin, project, rules_url, agent, channel, bridge):
        rule = make_rule(project, owner=admin[0], trigger_type="manual", actions=[task_action(agent, channel=channel)])
        res = admin[1].post(rules_url(project.id, f"{rule.id}/test/"), {}, format="json")
        assert res.status_code == 200 and res.data["would_run"] is True
        assert res.data["actions"][0]["plan"].startswith("Run Maia as") and "#ops" in res.data["actions"][0]["plan"]
        assert not bridge.calls and not AutomationAgentTask.objects.exists()

    def test_the_recipes_are_served_in_the_workspace_time_zone_and_save(
        self, admin, workspace, project, rules_url, agent, channel
    ):
        workspace.timezone = "Europe/Berlin"
        workspace.save()
        res = admin[1].get(f"/api/v1/workspaces/{workspace.slug}/automation-types/")
        recipes = {recipe["key"]: recipe for recipe in res.data["recipes"]}
        assert set(recipes) == {"morning_intake_triage", "weekly_project_status", "stale_item_sweep"}
        assert recipes["morning_intake_triage"]["rule"]["trigger_config"] == {
            "cron": "0 8 * * 1-5",
            "timezone": "Europe/Berlin",
        }
        assert recipes["weekly_project_status"]["rule"]["trigger_config"]["cron"] == "0 9 * * 1"
        for recipe in recipes.values():
            body = dict(recipe["rule"])
            body["actions"] = [dict(action) for action in body["actions"]]
            body["actions"][0]["config"] = {
                **body["actions"][0]["config"],
                "agent_id": str(agent.id),
                "channel_id": str(channel.id),
            }
            assert recipe["to_fill"] == ["actions[0].config.agent_id", "actions[0].config.channel_id"]
            created = admin[1].post(rules_url(project.id), body, format="json")
            assert created.status_code == 201, created.data
            assert created.data["next_run_at"] is not None

    def test_guests_cannot_read_the_types(self, guest, workspace):
        assert guest[1].get(f"/api/v1/workspaces/{workspace.slug}/automation-types/").status_code == 403

    def test_a_member_reads_recipes_and_agents(self, member, workspace, agent):
        res = member[1].get(f"/api/v1/workspaces/{workspace.slug}/automation-types/")
        assert res.status_code == 200 and res.data["agents"][0]["id"] == str(agent.id)
        assert len(res.data["recipes"]) == 3
