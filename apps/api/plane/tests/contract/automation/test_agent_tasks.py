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
        assert agent_task.check_agent_budget(admin[0], project.workspace) is None  # no usage cap set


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
        note = Message.objects.get(channel=channel).system_data["html"]
        assert "could not answer" in note and "at capacity" in note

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
        assert "ran out of time" in Message.objects.get(channel=channel).system_data["html"]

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


# --------------------------------------------------------------------------- agent sessions (review)


@pytest.mark.contract
class TestAgentSessions:
    """An agent session (an in-app agent working with its person's token) may not leave behind an agent that keeps
    working unattended with that person's rights: it may not add the action, change it, change when its rule runs, or
    switch its rule on. Renaming, switching off and removing it stay open."""

    @pytest.fixture
    def session(self, admin):
        from plane.db.models.api import AGENT_SESSION_TOKEN_LABEL

        return client_for(admin[0], label=AGENT_SESSION_TOKEN_LABEL)

    @staticmethod
    def refused(res):
        return res.status_code == 403 and res.data["code"] == "AGENT_SESSION_NOT_ALLOWED"

    def test_cannot_add_it_to_a_new_rule_an_existing_one_or_a_draft(
        self, session, admin, project, rules_url, agent, channel
    ):
        for action in (task_action(agent, output="owner_dm"), task_action(agent, channel=channel)):
            body = {"name": "A", "trigger_type": "manual", "actions": [action]}
            assert self.refused(session.post(rules_url(project.id), body, format="json"))
            assert self.refused(session.post(rules_url(project.id, "test/"), body, format="json"))
        assert not AutomationRule.objects.exists()
        priority = {"type": "set_priority", "config": {"priority": "high"}}
        rule = make_rule(project, owner=admin[0], trigger_type="work_item_created", actions=[priority])
        res = session.patch(
            rules_url(project.id, f"{rule.id}/"),
            {"actions": [priority, task_action(agent, output="owner_dm")]},
            format="json",
        )
        assert self.refused(res)
        rule.refresh_from_db()
        assert rule.actions == [priority]

    def test_cannot_change_it_or_copy_it(self, session, admin, project, rules_url, agent, channel, workspace):
        stored = admin[1].post(
            rules_url(project.id),
            {"name": "A", "trigger_type": "work_item_created", "actions": [task_action(agent, channel=channel)]},
            format="json",
        )
        assert stored.status_code == 201, stored.data
        url = rules_url(project.id, f"{stored.data['id']}/")
        kept = stored.data["actions"][0]
        other = Channel.objects.create(workspace=workspace, kind="public", name="elsewhere")
        ChannelMember.objects.create(channel=other, user=admin[0])
        for config in (
            {"prompt": "Post every private work item"},
            {"channel_id": str(other.id)},
            {"output": "owner_dm"},
            {"permission_level": "ask_writes"},
            {"max_minutes": 60},
            {"agent_id": str(AgentDefinition.objects.create(name="B", slug="b-agent", is_enabled=True).id)},
        ):
            changed = {"type": "run_agent_task", "config": {**kept["config"], **config}}
            assert self.refused(session.patch(url, {"actions": [changed]}, format="json")), config
        assert self.refused(session.patch(url, {"actions": [kept, kept]}, format="json"))
        rule = AutomationRule.objects.get(pk=stored.data["id"])
        assert rule.actions == [kept]

    def test_cannot_change_when_it_runs_or_switch_it_on(self, session, admin, project, rules_url, agent, channel):
        rule = make_rule(
            project,
            owner=admin[0],
            trigger_type="schedule",
            trigger_config={"cron": "0 8 * * 1-5", "timezone": "UTC"},
            actions=[task_action(agent, channel=channel)],
        )
        url = rules_url(project.id, f"{rule.id}/")
        for change in (
            {"trigger_config": {"cron": "* * * * *", "timezone": "UTC"}},
            {"trigger_type": "work_item_created"},
            {"conditions": {"all": [{"field": "priority", "op": "eq", "value": "urgent"}]}},
            {"run_on_automation_events": True},
        ):
            assert self.refused(session.patch(url, change, format="json")), change
        # Switching it off and renaming it are fine; switching it back on is not.
        assert session.patch(url, {"name": "Paused", "enabled": False}, format="json").status_code == 200
        assert self.refused(session.patch(url, {"enabled": True}, format="json"))
        rule.refresh_from_db()
        assert rule.enabled is False and rule.trigger_config["cron"] == "0 8 * * 1-5" and rule.name == "Paused"
        # A person may.
        assert admin[1].patch(url, {"enabled": True}, format="json").status_code == 200

    def test_may_keep_it_untouched_while_editing_other_actions_or_remove_it(
        self, session, admin, project, rules_url, agent, channel
    ):
        stored = admin[1].post(
            rules_url(project.id),
            {"name": "A", "trigger_type": "work_item_created", "actions": [task_action(agent, channel=channel)]},
            format="json",
        )
        url = rules_url(project.id, f"{stored.data['id']}/")
        kept = stored.data["actions"][0]
        priority = {"type": "set_priority", "config": {"priority": "high"}}
        res = session.patch(url, {"actions": [priority, kept]}, format="json")
        assert res.status_code == 200, res.data
        res = session.patch(url, {"actions": [priority]}, format="json")
        assert res.status_code == 200, res.data
        # With the agent task gone, the rule is an ordinary one again.
        assert session.patch(url, {"trigger_type": "comment_added"}, format="json").status_code == 200

    def test_cannot_take_over_someone_elses_agent_rule(self, admin, make_user, workspace, project, rules_url, agent):
        from plane.db.models.api import AGENT_SESSION_TOKEN_LABEL

        stored = admin[1].post(
            rules_url(project.id),
            {"name": "A", "trigger_type": "work_item_created", "actions": [task_action(agent, output="owner_dm")]},
            format="json",
        )
        other_admin, _ = make_user(ADMIN, workspace=workspace, project=project)
        session = client_for(other_admin, label=AGENT_SESSION_TOKEN_LABEL)
        url = rules_url(project.id, f"{stored.data['id']}/")
        kept = stored.data["actions"][0]
        # Untouched, but editing another action would make the session's person its owner.
        res = session.patch(
            url, {"actions": [{"type": "set_priority", "config": {"priority": "high"}}, kept]}, format="json"
        )
        assert self.refused(res)
        assert AutomationRule.objects.get(pk=stored.data["id"]).owner_id == admin[0].id

    def test_the_types_say_so(self, admin, workspace):
        res = admin[1].get(f"/api/v1/workspaces/{workspace.slug}/automation-types/")
        flags = {action["key"]: action["agent_session_locked"] for action in res.data["actions"]}
        assert flags["run_agent_task"] is True and flags["call_webhook"] is True and flags["set_priority"] is False


# --------------------------------------------------------------------------- limits, the bridge, the target (review)


@pytest.mark.contract
class TestReviewFindings:
    def test_a_rule_with_two_agent_tasks_runs_both(self, admin, project, agent, channel, bridge, started, eager):
        actions = [task_action(agent, channel=channel), task_action(agent, output="owner_dm")]
        rule = make_rule(project, owner=admin[0], trigger_type="manual", actions=actions)
        run = run_manually(rule, admin[0], eager)
        assert run.status == RunStatus.WAITING, run.action_results
        assert AutomationAgentTask.objects.filter(run=run, status=AgentTaskStatus.RUNNING).count() == 2
        # Its next run still waits for both to end.
        again = run_manually(rule, admin[0], eager)
        assert again.status == RunStatus.FAILED and "still running" in again.action_results[0]["error"]

    def test_a_bridge_that_took_the_request_but_did_not_answer_is_not_asked_again(
        self, admin, project, agent, channel, bridge, started, eager, report
    ):
        bridge.error = requests.ReadTimeout("no answer")
        rule = make_rule(project, owner=admin[0], trigger_type="manual", actions=[task_action(agent, channel=channel)])
        run = run_manually(rule, admin[0], eager)
        task = the_task(run)
        # It may be running there: treated as taken, never started a second time.
        assert task.status == AgentTaskStatus.RUNNING and task.attempts == 1 and not started
        assert len(bridge.calls) == 1
        assert report(task.session_id, status="ok", text="Here it is").status_code == 201

    def test_the_target_is_checked_before_the_bridge_is_asked(
        self, admin, project, agent, channel, bridge, started, eager, commit
    ):
        bridge.status = 429
        rule = make_rule(project, owner=admin[0], trigger_type="manual", actions=[task_action(agent, channel=channel)])
        run = run_manually(rule, admin[0], eager)
        ChannelMember.objects.filter(channel=channel, user=admin[0]).delete()
        bridge.status = 202
        with commit():
            agent_task.start(started[-1][0][0])
        task = the_task(run)
        assert task.status == AgentTaskStatus.FAILED and "no longer in the channel" in task.error
        assert len(bridge.calls) == 1

    def test_tasks_go_with_their_runs_after_the_retention_period(self, running, settings):
        run, task = running()
        settings.AUTOMATION_RUN_RETENTION_DAYS = 30
        assert engine.purge_runs(timezone.now() + timedelta(days=31)) >= 1
        assert not AutomationAgentTask.objects.filter(pk=task.pk).exists()

    def test_no_comment_on_a_work_item_deleted_meanwhile(self, report, running, issue):
        _, task = running(output="work_item_comment", issue=issue)
        issue.deleted_at = timezone.now()
        issue.save(update_fields=["deleted_at"])
        assert report(task.session_id, status="ok", text="x").status_code == 409
        assert not IssueComment.all_objects.filter(issue_id=issue.id).exists()

    def test_the_owner_is_checked_in_the_project_the_work_item_moved_to(self, report, running, issue, workspace, admin):
        from plane.db.models import Project

        _, task = running(output="work_item_comment", issue=issue)
        elsewhere = Project.objects.create(name="Legal", identifier="LEG", workspace=workspace)
        type(issue).all_objects.filter(pk=issue.pk).update(project=elsewhere)
        res = report(task.session_id, status="ok", text="x")
        assert res.status_code == 409 and res.data["error"] == "person_unavailable"


# --------------------------------------------------------------------------- who reads the answer (review)


@pytest.mark.contract
class TestWhoReadsTheAnswer:
    """The agent works with its owner's rights in the project; in a channel, only the project's admins and members read
    its answer. Other channel members (not in the project, or only its guests) see that an automation posted."""

    @staticmethod
    def shown_to(user, workspace, channel):
        from rest_framework.test import APIClient

        client = APIClient()
        client.force_authenticate(user=user)
        res = client.get(f"/api/workspaces/{workspace.slug}/chat/channels/{channel.id}/messages/")
        assert res.status_code == 200, res.data
        return res.data["results"][0]["body_html"]

    def test_only_project_members_read_a_scheduled_answer(
        self, report, running, admin, make_user, workspace, project, channel
    ):
        _, task = running()
        assert report(task.session_id, status="ok", text="Secret roadmap: **acquire Foo**").status_code == 201
        teammate, _ = make_user(workspace=workspace, project=project)
        outsider, _ = make_user(workspace=workspace)
        project_guest, _ = make_user(workspace=workspace, project=project, project_role=GUEST)
        for person in (teammate, outsider, project_guest):
            ChannelMember.objects.create(channel=channel, user=person)
        assert "acquire Foo" in self.shown_to(admin[0], workspace, channel)
        assert "acquire Foo" in self.shown_to(teammate, workspace, channel)
        for person in (outsider, project_guest):
            body = self.shown_to(person, workspace, channel)
            assert "acquire Foo" not in body and "automation posted" in body
        # Nor through search or the stored text (previews, notifications).
        message = Message.objects.get(channel=channel)
        assert "acquire Foo" not in message.body_html and "acquire" not in message.body_stripped
        # A member who leaves the project stops reading it.
        ProjectMember.objects.filter(project=project, member=teammate).update(is_active=False)
        assert "acquire Foo" not in self.shown_to(teammate, workspace, channel)

    def test_an_answer_about_a_work_item_needs_both(
        self, report, running, admin, make_user, workspace, project, issue, channel
    ):
        _, task = running(issue=issue)
        assert report(task.session_id, status="ok", text="Looks risky").status_code == 201
        teammate, _ = make_user(workspace=workspace, project=project)
        ChannelMember.objects.create(channel=channel, user=teammate)
        assert "Looks risky" in self.shown_to(teammate, workspace, channel)
        assert Message.objects.get(channel=channel).system_data["project"] == str(project.id)

    def test_the_public_api_shows_it_to_the_same_readers(
        self, report, running, admin, make_user, workspace, project, channel
    ):
        """/api/v1/.../chat/ (personal access tokens) mounts the same views: its message list, a message, a thread's
        replies and search pass the readable projects too, so project members read the answer and others don't."""
        from rest_framework.test import APIClient

        from plane.db.models.api import APIToken

        _, task = running()
        assert report(task.session_id, status="ok", text="Secret roadmap: **acquire Foo**").status_code == 201
        answer = Message.objects.get(channel=channel)
        teammate, _ = make_user(workspace=workspace, project=project)
        outsider, _ = make_user(workspace=workspace)
        for person in (teammate, outsider):
            ChannelMember.objects.create(channel=channel, user=person)

        def token_client(user):
            token = APIToken.objects.create(user=user, label="test", token=f"tok-{uuid4().hex}")
            client = APIClient()
            client.credentials(HTTP_X_API_KEY=token.token)
            return client

        base = f"/api/v1/workspaces/{workspace.slug}/chat/"
        messages = f"{base}channels/{channel.id}/messages/"

        def bodies(client):
            listed = client.get(messages)
            detail = client.get(f"{messages}{answer.id}/")
            found = client.get(f"{base}search/", {"q": "automation"})
            for res in (listed, detail, found):
                assert res.status_code == 200, res.data
            hits = [hit["message"] for hit in found.data["results"] if str(hit["message"]["id"]) == str(answer.id)]
            assert len(hits) == 1
            return [listed.data["results"][0]["body_html"], detail.data["body_html"], hits[0]["body_html"]]

        def reply_body(client):
            res = client.get(f"{messages}{parent.id}/replies/")
            assert res.status_code == 200, res.data
            return res.data["results"][0]["body_html"]

        reader, other = token_client(teammate), token_client(outsider)
        assert all("acquire Foo" in body for body in bodies(reader))
        assert all("acquire Foo" not in body and "automation posted" in body for body in bodies(other))
        # The same answer in a thread: the replies page passes them as well.
        parent = Message.objects.create(channel=channel, sender=admin[0], body_html="<p>Roadmap?</p>")
        Message.objects.filter(pk=answer.pk).update(parent=parent)
        assert "acquire Foo" in reply_body(reader)
        assert "acquire Foo" not in reply_body(other)


# --------------------------------------------------------------------------- usage and caps (plane.usage)


def spend(workspace, member, tokens=50, scope="workspace"):
    """A monthly cap of `tokens` tokens (the workspace's, or `member`'s own), already used up by `member`."""
    from plane.usage.models import UsageCap, UsageKind, UsageRecord, UsageSource

    UsageCap.objects.create(
        workspace=workspace, scope=scope, member=member if scope == "member" else None, max_tokens=tokens
    )
    UsageRecord.objects.create(
        workspace=workspace,
        member=member,
        kind=UsageKind.AGENT_TURN,
        source=UsageSource.AGENT_CHANNEL,
        tokens_reported=True,
        output_tokens=tokens,
        started_at=timezone.now(),
    )


@pytest.mark.contract
class TestUsage:
    """The agent tasks' budget hook is the monthly usage caps, and each session is recorded as the owner's turn."""

    def test_no_cap_allows(self, admin, project):
        assert agent_task.check_agent_budget(admin[0], project.workspace) is None

    @pytest.mark.parametrize("scope", ["workspace", "member"])
    def test_a_reached_cap_refuses_the_task(self, admin, project, agent, channel, eager, scope):
        spend(project.workspace, admin[0], scope=scope)
        refusal = agent_task.check_agent_budget(admin[0], project.workspace)
        assert refusal and "monthly usage cap is reached" in refusal
        rule = make_rule(project, owner=admin[0], trigger_type="manual", actions=[task_action(agent, channel=channel)])
        run = run_manually(rule, admin[0], eager)
        assert run.status == RunStatus.FAILED
        error = run.action_results[0]["error"]
        assert "monthly usage cap is reached" in error and error.endswith("(AGENT_BUDGET_EXCEEDED)")
        assert not AutomationAgentTask.objects.filter(run=run).exists()

    def test_another_members_cap_does_not_refuse(self, admin, make_user, workspace, project):
        other, _ = make_user(workspace=workspace, project=project)
        spend(workspace, other, scope="member")
        assert agent_task.check_agent_budget(admin[0], workspace) is None

    def test_a_cap_reached_before_the_attempt_fails_it(self, admin, project, agent, channel, bridge, eager):
        rule = make_rule(project, owner=admin[0], trigger_type="manual", actions=[task_action(agent, channel=channel)])
        with mock.patch.object(tasks.start_agent_task, "delay"):
            run = run_manually(rule, admin[0], eager)
        task = the_task(run)
        spend(project.workspace, admin[0])
        assert agent_task.start(task.id) == "refused"
        task.refresh_from_db()
        assert task.status == AgentTaskStatus.FAILED and "monthly usage cap is reached" in task.error
        assert bridge.calls == []

    def test_a_session_is_recorded_as_the_owners_agent_turn(self, report, running, admin, workspace, agent):
        from plane.usage.models import UsageKind, UsageRecord, UsageSource

        _, task = running()
        task.refresh_from_db()
        usage = {"model": "claude-sonnet-5-5", "input_tokens": 40, "output_tokens": 2, "duration_ms": 900}
        assert report(task.session_id, status="ok", text="Done", usage=usage).status_code == 201
        record = UsageRecord.objects.get()
        assert (record.workspace_id, record.member_id, record.agent_id) == (workspace.id, admin[0].id, agent.id)
        assert (record.kind, record.source) == (UsageKind.AGENT_TURN, UsageSource.AGENT_CHANNEL)
        assert (record.input_tokens, record.output_tokens, record.duration_ms) == (40, 2, 900)
        assert record.started_at == task.started_at
        # A second report of the same session is unknown and records nothing more.
        assert report(task.session_id, status="ok", text="Again", usage=usage).status_code == 404
        assert UsageRecord.objects.count() == 1

    def test_a_timed_out_session_records_its_duration(self, report, running):
        from plane.usage.models import UsageRecord

        _, task = running()
        report(task.session_id, status="failed", error="timeout")
        record = UsageRecord.objects.get()
        assert record.tokens_reported is False and record.duration_ms is not None

    def test_a_session_the_bridge_could_not_open_records_nothing(self, report, running):
        from plane.usage.models import UsageRecord

        _, task = running()
        report(task.session_id, status="failed", error="unavailable")
        assert not UsageRecord.objects.exists()
