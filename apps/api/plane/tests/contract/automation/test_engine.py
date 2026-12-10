# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""The engine end to end: a change made through the public API sets rules off, their runs are logged, and their
actions are applied by the Automation bot. Every trigger, every action, the conditions and the guards."""

import hashlib
import hmac
import json
from datetime import date, timedelta
from unittest import mock

import pytest
import requests
from django.utils import timezone

from plane.automation import engine
from plane.automation.bot import automation_bot
from plane.automation.models import AutomationRule, AutomationRun, RunStatus
from plane.chat.models import Channel, ChannelMember, Message
from plane.coding.models import CodingJob, ProjectCodingSettings
from plane.db.models import Issue, IssueAssignee, IssueComment, IssueLabel, State
from plane.nexus.models import Customer, CustomerRequest

from .conftest import MEMBER, FakeResponse, make_issue, make_rule, update_issue

SET_HIGH = [{"type": "set_priority", "config": {"priority": "high"}}]


def runs(rule):
    return list(AutomationRun.objects.filter(rule=rule).order_by("created_at"))


def comments(issue):
    return list(IssueComment.objects.filter(issue=issue).order_by("created_at"))


def create_item(client, project, name="New item", **extra):
    return client.post(
        f"/api/v1/workspaces/{project.workspace.slug}/projects/{project.id}/work-items/",
        {"name": name, **extra},
        format="json",
    )


@pytest.mark.contract
class TestTriggers:
    def test_work_item_created(self, admin, project, eager):
        rule = make_rule(project, owner=admin[0], actions=SET_HIGH)
        with eager.flow():
            res = create_item(admin[1], project)
        assert res.status_code == 201, res.data
        issue = Issue.objects.get(pk=res.data["id"])
        assert issue.priority == "high"
        [run] = runs(rule)
        assert run.status == RunStatus.SUCCEEDED and run.issue_id == issue.id
        assert run.event["kind"] == "work_item.created" and run.event["actor_id"] == str(admin[0].id)
        assert run.conditions_matched is True
        assert run.action_results[0]["status"] == "succeeded" and run.definition["actions"] == SET_HIGH
        # The change is the bot's, in the activity log like any other.
        bot = automation_bot(project.workspace)
        assert issue.issue_activity.filter(field="priority", actor=bot).exists()

    def test_work_item_updated_field_from_to(self, admin, issue, project, eager):
        rule = make_rule(
            project,
            owner=admin[0],
            trigger_type="work_item_updated",
            trigger_config={"field": "priority", "from": "none", "to": "urgent"},
            actions=[{"type": "add_comment", "config": {"text": "Escalated: {{work_item.key}}"}}],
        )
        with eager.flow():
            update_issue(admin[1], issue, {"priority": "low"})
            update_issue(admin[1], issue, {"name": "Renamed"})
        assert runs(rule) == []
        with eager.flow():
            update_issue(admin[1], issue, {"priority": "urgent"})
        assert runs(rule) == []  # from low, not none
        issue2 = make_issue(project, "Second")
        with eager.flow():
            update_issue(admin[1], issue2, {"priority": "urgent"})
        [run] = runs(rule)
        assert run.status == RunStatus.SUCCEEDED
        [comment] = comments(issue2)
        assert f"Escalated: APP-{issue2.sequence_id}" in comment.comment_html
        assert comment.actor == automation_bot(project.workspace)

    def test_change_made_in_the_web_app(self, admin, issue, project, eager):
        from .conftest import session_for

        rule = make_rule(
            project,
            owner=admin[0],
            trigger_type="work_item_updated",
            trigger_config={"field": "priority", "to": "urgent"},
            actions=[{"type": "add_comment", "config": {"text": "seen"}}],
        )
        url = f"/api/workspaces/{project.workspace.slug}/projects/{project.id}/issues/{issue.id}/"
        with eager.flow():
            res = session_for(admin[0]).patch(url, {"priority": "urgent"}, format="json")
        assert res.status_code in (200, 204), res.data
        [run] = runs(rule)
        assert run.status == RunStatus.SUCCEEDED and len(comments(issue)) == 1

    def test_state_changed_to_state_and_group(self, admin, issue, project, states, eager):
        to_done = make_rule(
            project,
            owner=admin[0],
            name="to done",
            trigger_type="state_changed",
            trigger_config={"to_state_id": str(states["done"].id)},
            actions=SET_HIGH,
        )
        to_started = make_rule(
            project,
            owner=admin[0],
            name="started",
            trigger_type="state_changed",
            trigger_config={"to_state_group": "started"},
            actions=[{"type": "set_priority", "config": {"priority": "low"}}],
        )
        with eager.flow():
            update_issue(admin[1], issue, {"state": str(states["in progress"].id)})
        assert [len(runs(to_done)), len(runs(to_started))] == [0, 1]
        issue.refresh_from_db()
        assert issue.priority == "low"
        with eager.flow():
            update_issue(admin[1], issue, {"state": str(states["done"].id)})
        assert [len(runs(to_done)), len(runs(to_started))] == [1, 1]
        issue.refresh_from_db()
        assert issue.priority == "high"

    def test_label_added(self, admin, issue, project, labels, eager):
        rule = make_rule(
            project,
            owner=admin[0],
            trigger_type="label_added",
            trigger_config={"label_id": str(labels["bug"].id)},
            actions=SET_HIGH,
        )
        with eager.flow():
            update_issue(admin[1], issue, {"labels": [str(labels["urgent"].id)]})
        assert runs(rule) == []
        with eager.flow():
            update_issue(admin[1], issue, {"labels": [str(labels["urgent"].id), str(labels["bug"].id)]})
        assert len(runs(rule)) == 1
        with eager.flow():
            update_issue(admin[1], issue, {"labels": [str(labels["urgent"].id)]})  # removing does not count
        assert len(runs(rule)) == 1

    def test_assignee_changed(self, admin, member, issue, project, eager):
        rule = make_rule(
            project,
            owner=admin[0],
            trigger_type="assignee_changed",
            trigger_config={"change": "removed"},
            actions=SET_HIGH,
        )
        with eager.flow():
            update_issue(admin[1], issue, {"assignees": [str(member[0].id)]})
        assert runs(rule) == []
        with eager.flow():
            update_issue(admin[1], issue, {"assignees": []})
        [run] = runs(rule)
        assert run.event["changes"][0]["old_id"] == str(member[0].id)

    def test_comment_added(self, admin, member, issue, project, eager):
        rule = make_rule(
            project,
            owner=admin[0],
            trigger_type="comment_added",
            trigger_config={"contains": "urgent"},
            actions=[{"type": "add_comment", "config": {"text": "{{actor.name}} said: {{event.comment}}"}}],
        )
        url = f"/api/v1/workspaces/{project.workspace.slug}/projects/{project.id}/work-items/{issue.id}/comments/"
        with eager.flow():
            member[1].post(url, {"comment_html": "<p>later</p>"}, format="json")
        assert runs(rule) == []
        with eager.flow():
            res = member[1].post(url, {"comment_html": "<p>This is URGENT <b>now</b></p>"}, format="json")
        assert res.status_code == 201, res.data
        [run] = runs(rule)
        assert run.status == RunStatus.SUCCEEDED, run.action_results
        # The bot's own comment does not set the rule off again (it contains "urgent" too).
        bot_comment = comments(issue)[-1]
        assert bot_comment.actor == automation_bot(project.workspace)
        assert "Mia Member said: This is URGENT now" in bot_comment.comment_html

    def test_customer_request_created(self, admin, workspace, project, eager):
        channel = Channel.objects.create(workspace=workspace, kind="public", name="sales")
        rule = make_rule(
            workspace=workspace,
            owner=admin[0],
            trigger_type="customer_request_created",
            actions=[
                {"type": "notify", "config": {"channel_id": str(channel.id), "text": "New: {{customer_request.name}}"}}
            ],
        )
        customer = Customer.objects.create(workspace=workspace, name="Acme")
        with eager.flow():
            CustomerRequest.objects.create(workspace=workspace, customer=customer, name="SSO please")
        [run] = runs(rule)
        assert run.status == RunStatus.SUCCEEDED, run.action_results
        message = Message.objects.get(channel=channel)
        assert message.system_event == "automation" and "New: SSO please" in message.body_html

    def test_manual(self, admin, member, issue, project, rules_url, eager):
        rule = make_rule(project, owner=admin[0], trigger_type="manual", actions=SET_HIGH)
        with eager.flow():
            res = member[1].post(
                rules_url(project.id, f"{rule.id}/run/"), {"work_item_id": str(issue.id)}, format="json"
            )
        assert res.status_code == 202, res.data
        issue.refresh_from_db()
        assert issue.priority == "high"
        run = AutomationRun.objects.get(pk=res.data["id"])
        assert run.status == RunStatus.SUCCEEDED and run.triggered_by == member[0]


@pytest.mark.contract
class TestSchedule:
    def test_due_rule_runs_once_and_moves_on(self, admin, project, eager):
        rule = make_rule(
            project,
            owner=admin[0],
            trigger_type="schedule",
            trigger_config={"cron": "0 9 * * *", "timezone": "Europe/Berlin"},
            actions=[
                {"type": "create_work_item", "config": {"name": "Daily check {{now.date}}", "priority": "medium"}},
                {"type": "add_comment", "config": {"text": "Made by {{rule.name}}"}},
            ],
        )
        assert rule.next_run_at is not None
        due = rule.next_run_at
        with eager.flow():
            assert engine.run_due_schedules(now=due - timedelta(minutes=1)) == 0
            assert engine.run_due_schedules(now=due + timedelta(seconds=5)) == 1
            assert engine.run_due_schedules(now=due + timedelta(seconds=30)) == 0
        rule.refresh_from_db()
        assert rule.next_run_at == due + timedelta(days=1) or rule.next_run_at > due
        [run] = runs(rule)
        assert run.status == RunStatus.SUCCEEDED, run.action_results
        assert run.event_id == f"schedule:{rule.id}:{due.isoformat()}"
        created = Issue.objects.get(pk=run.action_results[0]["detail"]["work_item_id"])
        assert created.name.startswith("Daily check") and created.priority == "medium"
        assert created.created_by == automation_bot(project.workspace)
        # The comment went on the work item the first action created.
        assert "Made by Rule" in comments(created)[0].comment_html

    def test_missed_times_are_not_caught_up(self, admin, project, eager):
        rule = make_rule(
            project,
            owner=admin[0],
            trigger_type="schedule",
            trigger_config={"cron": "*/5 * * * *", "timezone": "UTC"},
            actions=[{"type": "create_work_item", "config": {"name": "tick"}}],
        )
        later = rule.next_run_at + timedelta(hours=3)
        with eager.flow():
            assert engine.run_due_schedules(now=later) == 1
        rule.refresh_from_db()
        assert later < rule.next_run_at <= later + timedelta(minutes=5)

    def test_disabled_rule_does_not_run(self, admin, project, eager):
        rule = make_rule(
            project,
            owner=admin[0],
            trigger_type="schedule",
            trigger_config={"cron": "* * * * *", "timezone": "UTC"},
            actions=[{"type": "create_work_item", "config": {"name": "tick"}}],
        )
        AutomationRule.objects.filter(pk=rule.pk).update(enabled=False)
        with eager.flow():
            assert engine.run_due_schedules(now=timezone.now() + timedelta(minutes=5)) == 0


@pytest.mark.contract
class TestConditions:
    def test_not_matched_is_logged_and_does_nothing(self, admin, issue, project, labels, eager):
        rule = make_rule(
            project,
            owner=admin[0],
            trigger_type="work_item_updated",
            conditions={"all": [{"field": "label_ids", "op": "contains", "value": str(labels["bug"].id)}]},
            actions=SET_HIGH,
        )
        with eager.flow():
            update_issue(admin[1], issue, {"name": "Changed"})
        [run] = runs(rule)
        assert run.status == RunStatus.NOT_MATCHED and run.conditions_matched is False
        assert run.condition_results[0]["result"] is False and run.action_results == []
        issue.refresh_from_db()
        assert issue.priority == "none"

    def test_and_or(self, admin, project, labels, eager):
        make_rule(
            project,
            owner=admin[0],
            conditions={
                "all": [
                    {"field": "name", "op": "contains", "value": "crash"},
                    {
                        "any": [
                            {"field": "label_ids", "op": "contains", "value": str(labels["bug"].id)},
                            {"field": "priority", "op": "gte", "value": "high"},
                        ]
                    },
                ]
            },
            actions=[{"type": "set_due_date", "config": {"days_from_now": 1}}],
        )
        with eager.flow():
            matching = create_item(admin[1], project, "App crash on start", labels=[str(labels["bug"].id)]).data
            urgent = create_item(admin[1], project, "Crash in sync", priority="urgent").data
            plain = create_item(admin[1], project, "Crash in docs").data
            other = create_item(admin[1], project, "Typo", priority="urgent").data
        due = {row["id"]: Issue.objects.get(pk=row["id"]).target_date for row in (matching, urgent, plain, other)}
        tomorrow = date.today() + timedelta(days=1)
        assert due == {matching["id"]: tomorrow, urgent["id"]: tomorrow, plain["id"]: None, other["id"]: None}


@pytest.mark.contract
class TestActions:
    def run_on(self, project, issue, admin, actions, eager):
        rule = make_rule(project, owner=admin[0], trigger_type="manual", actions=actions)
        with eager.flow():
            run = engine.start_manual(rule, admin[0], issue)
        run.refresh_from_db()
        issue.refresh_from_db()
        return run

    def test_set_state_by_id_and_by_group(self, admin, issue, project, states, eager):
        run = self.run_on(
            project, issue, admin, [{"type": "set_state", "config": {"state_id": str(states["in progress"].id)}}], eager
        )
        assert run.status == RunStatus.SUCCEEDED and issue.state == states["in progress"]
        run = self.run_on(project, issue, admin, [{"type": "set_state", "config": {"state_group": "completed"}}], eager)
        assert run.status == RunStatus.SUCCEEDED and issue.state == states["done"]
        run = self.run_on(project, issue, admin, [{"type": "set_state", "config": {"state_group": "cancelled"}}], eager)
        assert run.status == RunStatus.FAILED and "no cancelled state" in run.action_results[0]["error"]

    def test_assignees_add_remove_set(self, admin, member, issue, project, eager):
        self.run_on(
            project,
            issue,
            admin,
            [{"type": "set_assignees", "config": {"mode": "add", "user_ids": [str(member[0].id)]}}],
            eager,
        )
        assert set(IssueAssignee.objects.filter(issue=issue).values_list("assignee_id", flat=True)) == {member[0].id}
        self.run_on(
            project,
            issue,
            admin,
            [{"type": "set_assignees", "config": {"mode": "add", "user_ids": [str(admin[0].id)]}}],
            eager,
        )
        assert IssueAssignee.objects.filter(issue=issue).count() == 2
        self.run_on(
            project,
            issue,
            admin,
            [{"type": "set_assignees", "config": {"mode": "remove", "user_ids": [str(member[0].id)]}}],
            eager,
        )
        assert list(IssueAssignee.objects.filter(issue=issue).values_list("assignee_id", flat=True)) == [admin[0].id]
        self.run_on(
            project, issue, admin, [{"type": "set_assignees", "config": {"mode": "set", "user_ids": []}}], eager
        )
        assert not IssueAssignee.objects.filter(issue=issue).exists()

    def test_labels(self, admin, issue, project, labels, eager):
        bug, urgent = str(labels["bug"].id), str(labels["urgent"].id)
        self.run_on(
            project,
            issue,
            admin,
            [{"type": "set_labels", "config": {"mode": "add", "label_ids": [bug, urgent]}}],
            eager,
        )
        assert IssueLabel.objects.filter(issue=issue).count() == 2
        self.run_on(
            project, issue, admin, [{"type": "set_labels", "config": {"mode": "set", "label_ids": [urgent]}}], eager
        )
        assert list(IssueLabel.objects.filter(issue=issue).values_list("label_id", flat=True)) == [labels["urgent"].id]

    def test_due_date(self, admin, issue, project, eager):
        self.run_on(project, issue, admin, [{"type": "set_due_date", "config": {"date": "2030-01-31"}}], eager)
        assert issue.target_date == date(2030, 1, 31)
        self.run_on(project, issue, admin, [{"type": "set_due_date", "config": {"clear": True}}], eager)
        assert issue.target_date is None
        Issue.objects.filter(pk=issue.pk).update(start_date=date(2031, 1, 1))
        run = self.run_on(project, issue, admin, [{"type": "set_due_date", "config": {"date": "2030-01-31"}}], eager)
        assert run.status == RunStatus.FAILED and "before the start date" in run.action_results[0]["error"]

    def test_comment_text_is_escaped(self, admin, issue, project, eager):
        Issue.objects.filter(pk=issue.pk).update(name="<script>alert(1)</script>")
        self.run_on(
            project, issue, admin, [{"type": "add_comment", "config": {"text": "About {{work_item.name}}"}}], eager
        )
        html_text = comments(issue)[0].comment_html
        assert "<script>" not in html_text and "&lt;script&gt;" in html_text

    def test_notify_channel_hides_the_text_from_non_members(self, admin, issue, project, workspace, make_user, eager):
        channel = Channel.objects.create(workspace=workspace, kind="public", name="ops")
        run = self.run_on(
            project,
            issue,
            admin,
            [{"type": "notify", "config": {"channel_id": str(channel.id), "text": "Look at {{work_item.name}}"}}],
            eager,
        )
        assert run.status == RunStatus.SUCCEEDED, run.action_results
        message = Message.objects.get(channel=channel)
        assert message.sender is None and message.system_event == "automation"
        assert "Login breaks" not in message.body_html  # stored body is the generic line
        from plane.automation.actions.notify import body_for_reader

        assert "Look at Login breaks" in body_for_reader(message, {str(issue.id): "APP-1"})
        assert "Login breaks" not in body_for_reader(message, {})

    def test_notify_dm_from_the_bot(self, admin, member, issue, project, eager):
        run = self.run_on(
            project,
            issue,
            admin,
            [{"type": "notify", "config": {"user_id": str(member[0].id), "text": "Yours"}}],
            eager,
        )
        assert run.status == RunStatus.SUCCEEDED, run.action_results
        channel = Channel.objects.get(pk=run.action_results[0]["detail"]["channel_id"])
        bot = automation_bot(project.workspace)
        assert channel.kind == "dm" and set(
            ChannelMember.objects.filter(channel=channel).values_list("user_id", flat=True)
        ) == {bot.id, member[0].id}
        self.run_on(
            project,
            issue,
            admin,
            [{"type": "notify", "config": {"user_id": str(member[0].id), "text": "Again"}}],
            eager,
        )
        assert Message.objects.filter(channel=channel).count() == 2  # the same DM

    def test_start_coding_job_as_the_owner(self, admin, issue, project, eager):
        actions = [{"type": "start_coding_job", "config": {"job_action": "fix_bug", "agent": "codex"}}]
        run = self.run_on(project, issue, admin, actions, eager)
        assert run.status == RunStatus.FAILED and "not set up" in run.action_results[0]["error"]
        ProjectCodingSettings.objects.create(project=project, enabled=True, repo_url="https://github.com/example/app")
        run = self.run_on(project, issue, admin, actions, eager)
        assert run.status == RunStatus.SUCCEEDED, run.action_results
        job = CodingJob.objects.get(pk=run.action_results[0]["detail"]["job_id"])
        assert job.requested_by == admin[0] and job.issue == issue

    def test_create_work_item_then_act_on_it(self, admin, issue, project, labels, eager):
        rule = make_rule(
            project,
            owner=admin[0],
            trigger_type="manual",
            actions=[
                {
                    "type": "create_work_item",
                    "config": {"name": "Follow up on {{work_item.key}}", "label_ids": [str(labels["bug"].id)]},
                },
                {"type": "set_priority", "config": {"priority": "urgent"}},
            ],
        )
        with eager.flow():
            run = engine.start_manual(rule, admin[0], issue)
        run.refresh_from_db()
        created = Issue.objects.get(pk=run.action_results[0]["detail"]["work_item_id"])
        assert created.name == f"Follow up on APP-{issue.sequence_id}"
        assert list(created.labels.values_list("id", flat=True)) == [labels["bug"].id]
        # The run had a work item already, so the second action acts on that one.
        issue.refresh_from_db()
        assert issue.priority == "urgent" and created.priority == "none"

    def test_target_gone_at_run_time(self, admin, issue, project, states, eager):
        doing = State.objects.create(name="Doing", group="started", project=project, workspace=project.workspace)
        rule = make_rule(
            project,
            owner=admin[0],
            trigger_type="manual",
            actions=[{"type": "set_state", "config": {"state_id": str(doing.id)}}, *SET_HIGH],
        )
        doing.delete()
        with eager.flow():
            run = engine.start_manual(rule, admin[0], issue)
        run.refresh_from_db()
        assert run.status == RunStatus.FAILED
        assert run.action_results[0]["status"] == "failed" and "state" in run.action_results[0]["error"]
        assert run.action_results[1]["status"] == "skipped"
        issue.refresh_from_db()
        assert issue.priority == "none"


@pytest.mark.contract
class TestWebhook:
    SECRET = "w" * 24

    def rule(self, project, admin):
        return make_rule(
            project,
            owner=admin[0],
            trigger_type="manual",
            actions=[
                {"type": "add_comment", "config": {"text": "before the webhook"}},
                {
                    "type": "call_webhook",
                    "config": {"url": "https://hooks.example.com/x", "secret": self.SECRET, "include_work_item": True},
                },
            ],
        )

    def test_signed_post(self, admin, issue, project, eager):
        rule = self.rule(project, admin)
        response = FakeResponse(200, b"ok")
        with mock.patch("plane.utils.url_security.pinned_fetch", return_value=response) as fetch, eager.flow():
            run = engine.start_manual(rule, admin[0], issue)
        run.refresh_from_db()
        assert run.status == RunStatus.SUCCEEDED, run.action_results
        kwargs = fetch.call_args.kwargs
        body = kwargs["data"]
        expected = "sha256=" + hmac.new(self.SECRET.encode(), body, hashlib.sha256).hexdigest()
        assert kwargs["headers"]["X-Nexus-Signature"] == expected
        assert kwargs["headers"]["X-Nexus-Delivery"] == f"{run.id}:1" and kwargs["timeout"] == 10
        payload = json.loads(body)
        assert payload["work_item"]["id"] == str(issue.id) and payload["rule"]["id"] == str(rule.id)
        assert run.action_results[1]["detail"]["status_code"] == 200

    def test_ssrf_refused_at_run_time(self, admin, issue, project, eager):
        rule = self.rule(project, admin)
        # Saved straight to the database, so only the check when sending stands in the way.
        rule.actions[1]["config"]["url"] = "http://127.0.0.1:8000/admin"
        rule.save()
        with eager.flow():
            run = engine.start_manual(rule, admin[0], issue)
        run.refresh_from_db()
        assert run.status == RunStatus.FAILED and "private" in run.action_results[1]["error"]

    def test_retry_skips_what_already_succeeded(self, admin, issue, project, eager):
        rule = self.rule(project, admin)
        down = FakeResponse(503, b"busy")
        up = FakeResponse(204)
        with mock.patch("plane.utils.url_security.pinned_fetch", side_effect=[down, up]), eager.flow():
            run = engine.start_manual(rule, admin[0], issue)
        run.refresh_from_db()
        assert run.status == RunStatus.QUEUED and run.attempts == 1 and "503" in run.error
        with mock.patch("plane.utils.url_security.pinned_fetch", side_effect=[up]), eager.flow():
            engine.execute(run.id)
        run.refresh_from_db()
        assert run.status == RunStatus.SUCCEEDED and run.attempts == 2
        assert len(comments(issue)) == 1  # the comment was not posted twice

    def test_gives_up_after_max_attempts(self, admin, issue, project, eager):
        rule = self.rule(project, admin)
        with mock.patch("plane.utils.url_security.pinned_fetch", side_effect=requests.Timeout()), eager.flow():
            run = engine.start_manual(rule, admin[0], issue)
            for _ in range(engine.MAX_ATTEMPTS):
                try:
                    engine.execute(run.id)
                except engine.RetryLater:
                    pass
        run.refresh_from_db()
        assert run.status == RunStatus.FAILED and run.attempts == engine.MAX_ATTEMPTS
        assert "did not answer" in run.action_results[1]["error"]

    def test_client_error_is_not_retried(self, admin, issue, project, eager):
        rule = self.rule(project, admin)
        with (
            mock.patch("plane.utils.url_security.pinned_fetch", return_value=FakeResponse(404)),
            eager.flow(),
        ):
            run = engine.start_manual(rule, admin[0], issue)
        run.refresh_from_db()
        assert run.status == RunStatus.FAILED and run.attempts == 1


@pytest.mark.contract
class TestGuards:
    def test_bot_changes_are_ignored_unless_opted_in(self, admin, issue, project, eager):
        first = make_rule(project, owner=admin[0], name="first", trigger_type="manual", actions=SET_HIGH)
        listener = make_rule(
            project,
            owner=admin[0],
            name="listener",
            trigger_type="work_item_updated",
            trigger_config={"field": "priority"},
            actions=[{"type": "add_comment", "config": {"text": "priority changed"}}],
        )
        with eager.flow():
            engine.start_manual(first, admin[0], issue)
        assert runs(listener) == []
        listener.run_on_automation_events = True
        listener.save()
        Issue.objects.filter(pk=issue.pk).update(priority="none")
        with eager.flow():
            engine.start_manual(first, admin[0], issue)
        [run] = runs(listener)
        assert run.status == RunStatus.SUCCEEDED and run.depth == 1
        assert run.event["automation"]["rule_id"] == str(first.id)

    def test_a_rule_never_sets_itself_off(self, admin, issue, project, eager):
        rule = make_rule(
            project,
            owner=admin[0],
            trigger_type="work_item_updated",
            run_on_automation_events=True,
            actions=[{"type": "set_priority", "config": {"priority": "urgent"}}],
        )
        with eager.flow():
            update_issue(admin[1], issue, {"name": "Touch"})
        assert len(runs(rule)) == 1

    def test_chains_stop_at_the_depth_limit(self, admin, issue, project, eager):
        ping = make_rule(
            project,
            owner=admin[0],
            name="ping",
            trigger_type="work_item_updated",
            trigger_config={"field": "priority", "to": "high"},
            run_on_automation_events=True,
            actions=[{"type": "set_priority", "config": {"priority": "low"}}],
        )
        pong = make_rule(
            project,
            owner=admin[0],
            name="pong",
            trigger_type="work_item_updated",
            trigger_config={"field": "priority", "to": "low"},
            run_on_automation_events=True,
            actions=[{"type": "set_priority", "config": {"priority": "high"}}],
        )
        with eager.flow():
            update_issue(admin[1], issue, {"priority": "high"})
        all_runs = sorted(runs(ping) + runs(pong), key=lambda run: run.depth)
        assert [run.depth for run in all_runs] == [0, 1, 2, 3]
        assert [run.status for run in all_runs] == [RunStatus.SUCCEEDED] * 3 + [RunStatus.SKIPPED]
        assert "Loop protection" in all_runs[-1].error

    def test_hourly_limit(self, admin, project, eager):
        rule = make_rule(project, owner=admin[0], max_runs_per_hour=2, actions=SET_HIGH)
        with eager.flow():
            for name in ("one", "two", "three"):
                create_item(admin[1], project, name)
        assert len(runs(rule)) == 2
        rule.refresh_from_db()
        assert rule.rate_limited_count == 1 and rule.last_rate_limited_at is not None

    def test_manual_run_over_the_limit_is_429(self, admin, issue, project, rules_url, eager):
        rule = make_rule(project, owner=admin[0], trigger_type="manual", max_runs_per_hour=1, actions=SET_HIGH)
        url = rules_url(project.id, f"{rule.id}/run/")
        with eager.flow():
            assert admin[1].post(url, {"work_item_id": str(issue.id)}, format="json").status_code == 202
            res = admin[1].post(url, {"work_item_id": str(issue.id)}, format="json")
        assert res.status_code == 429 and res.data["code"] == "RULE_RATE_LIMITED"

    def test_the_same_event_runs_a_rule_once(self, admin, issue, project, eager):
        rule = make_rule(
            project,
            owner=admin[0],
            trigger_type="work_item_updated",
            actions=[{"type": "add_comment", "config": {"text": "once"}}],
        )
        event = {
            "id": "activity:fixed",
            "kind": "work_item.updated",
            "workspace_id": str(project.workspace_id),
            "project_id": str(project.id),
            "issue_id": str(issue.id),
            "actor_id": str(admin[0].id),
            "changes": [{"field": "name", "old": "a", "new": "b", "old_id": None, "new_id": None}],
            "automation": None,
        }
        with eager.flow():
            engine.dispatch_and_queue(event)
            engine.dispatch_and_queue(event)
        [run] = runs(rule)
        with eager.flow():
            engine.execute(run.id)  # already finished: nothing happens
        assert len(comments(issue)) == 1

    def test_no_rules_no_dispatch(self, admin, issue, eager):
        with eager.flow():
            update_issue(admin[1], issue, {"priority": "high"})
        assert eager.dispatched == []

    def test_disabled_rule_and_rule_in_another_project(self, admin, project, eager, other_workspace):
        make_rule(project, owner=admin[0], enabled=False, actions=SET_HIGH)
        with eager.flow():
            res = create_item(admin[1], project)
        assert Issue.objects.get(pk=res.data["id"]).priority == "none"
        # The other workspace's manual rule never sees this event either.
        assert runs(other_workspace["rule"]) == []

    def test_drafts_and_archived_items_set_nothing_off(self, admin, project, eager):
        rule = make_rule(project, owner=admin[0], trigger_type="work_item_updated", actions=SET_HIGH)
        archived = make_issue(project, "Old", archived_at=timezone.now())
        with eager.flow():
            engine.dispatch_and_queue(
                {
                    "id": "activity:archived",
                    "kind": "work_item.updated",
                    "workspace_id": str(project.workspace_id),
                    "project_id": str(project.id),
                    "issue_id": str(archived.id),
                    "changes": [{"field": "name"}],
                }
            )
        assert runs(rule) == []

    def test_switched_off_or_deleted_before_it_ran(self, admin, issue, project):
        rule = make_rule(project, owner=admin[0], trigger_type="work_item_updated", actions=SET_HIGH)
        event = {
            "id": "activity:1",
            "kind": "work_item.updated",
            "workspace_id": str(project.workspace_id),
            "project_id": str(project.id),
            "issue_id": str(issue.id),
            "changes": [{"field": "name"}],
        }
        [run] = engine.dispatch(event)
        AutomationRule.objects.filter(pk=rule.pk).update(enabled=False)
        assert engine.execute(run.id).status == RunStatus.SKIPPED
        rule.refresh_from_db()
        rule.enabled = True
        rule.save()
        [run] = engine.dispatch({**event, "id": "activity:2"})
        issue.delete()
        assert engine.execute(run.id).status == RunStatus.SKIPPED

    def test_purge_old_runs(self, admin, project):
        rule = make_rule(project, owner=admin[0])
        old = AutomationRun.objects.create(
            rule=rule, workspace=project.workspace, event_id="old", trigger_type="manual"
        )
        AutomationRun.objects.filter(pk=old.pk).update(created_at=timezone.now() - timedelta(days=40))
        AutomationRun.objects.create(rule=rule, workspace=project.workspace, event_id="new", trigger_type="manual")
        assert engine.purge_runs() == 1
        assert list(AutomationRun.objects.values_list("event_id", flat=True)) == ["new"]


@pytest.mark.contract
class TestDryRunAndHistory:
    def test_dry_run_changes_nothing(self, admin, member, issue, project, labels, rules_url):
        rule = make_rule(
            project,
            owner=admin[0],
            conditions={"all": [{"field": "priority", "op": "eq", "value": "none"}]},
            actions=[
                *SET_HIGH,
                {"type": "set_labels", "config": {"mode": "add", "label_ids": [str(labels["bug"].id)]}},
            ],
        )
        res = member[1].post(rules_url(project.id, f"{rule.id}/test/"), {"work_item_id": str(issue.id)}, format="json")
        assert res.status_code == 200, res.data
        assert res.data["conditions_matched"] is True and res.data["would_run"] is True
        assert [a["valid"] for a in res.data["actions"]] == [True, True]
        assert "high" in res.data["actions"][0]["plan"]
        issue.refresh_from_db()
        assert issue.priority == "none" and not AutomationRun.objects.exists()

    def test_dry_run_reports_problems(self, admin, member, project, rules_url):
        rule = make_rule(project, owner=admin[0], actions=SET_HIGH)
        res = member[1].post(rules_url(project.id, f"{rule.id}/test/"), {}, format="json")
        assert res.status_code == 200
        assert res.data["actions"][0]["valid"] is False and "work item" in res.data["actions"][0]["error"]

    def test_draft_test(self, admin, issue, project, rules_url):
        body = {
            "trigger_type": "work_item_created",
            "conditions": {"all": [{"field": "priority", "op": "eq", "value": "urgent"}]},
            "actions": SET_HIGH,
            "work_item_id": str(issue.id),
        }
        res = admin[1].post(rules_url(project.id, "test/"), body, format="json")
        assert res.status_code == 200, res.data
        assert res.data["conditions_matched"] is False and res.data["would_run"] is False
        res = admin[1].post(rules_url(project.id, "test/"), {**body, "actions": [{"type": "nope"}]}, format="json")
        assert res.status_code == 400 and res.data["code"] == "INVALID_RULE"

    def test_work_item_of_another_project_is_404(self, admin, project, rules_url, other_workspace):
        rule = make_rule(project, owner=admin[0], trigger_type="manual", actions=SET_HIGH)
        body = {"work_item_id": str(other_workspace["issue"].id)}
        assert admin[1].post(rules_url(project.id, f"{rule.id}/test/"), body, format="json").status_code == 404
        assert admin[1].post(rules_url(project.id, f"{rule.id}/run/"), body, format="json").status_code == 404

    def test_run_needs_a_work_item_when_an_action_does(self, admin, project, rules_url):
        rule = make_rule(project, owner=admin[0], trigger_type="manual", actions=SET_HIGH)
        res = admin[1].post(rules_url(project.id, f"{rule.id}/run/"), {}, format="json")
        assert res.status_code == 400 and "work_item_id" in res.data["errors"]

    def test_guest_cannot_test_or_run(self, admin, guest, issue, project, rules_url):
        rule = make_rule(project, owner=admin[0], trigger_type="manual", actions=SET_HIGH)
        body = {"work_item_id": str(issue.id)}
        assert guest[1].post(rules_url(project.id, f"{rule.id}/test/"), body, format="json").status_code == 403
        assert guest[1].post(rules_url(project.id, f"{rule.id}/run/"), body, format="json").status_code == 403
        assert guest[1].get(rules_url(project.id, f"{rule.id}/runs/")).status_code == 403

    def test_history(self, admin, member, issue, project, rules_url, eager):
        rule = make_rule(
            project,
            owner=admin[0],
            trigger_type="manual",
            actions=[{"type": "call_webhook", "config": {"url": "https://hooks.example.com/x", "secret": "z" * 20}}],
        )
        with (
            mock.patch("plane.utils.url_security.pinned_fetch", return_value=FakeResponse(200)),
            eager.flow(),
        ):
            run = engine.start_manual(rule, admin[0], issue)
        res = member[1].get(rules_url(project.id, f"{rule.id}/runs/"))
        assert res.status_code == 200 and [row["id"] for row in res.data["results"]] == [str(run.id)]
        assert res.data["results"][0]["status"] == "succeeded" and res.data["results"][0]["rule_name"] == "Rule"
        assert member[1].get(rules_url(project.id, f"{rule.id}/runs/?status=nope")).status_code == 400
        res = member[1].get(rules_url(project.id, f"{rule.id}/runs/?status=failed"))
        assert res.data["results"] == []
        res = member[1].get(rules_url(project.id, f"{rule.id}/runs/{run.id}/"))
        assert res.status_code == 200
        config = res.data["definition"]["actions"][0]["config"]
        assert "secret" not in config and config["has_secret"] is True
        # The list shows the newest run.
        listed = member[1].get(rules_url(project.id)).data["results"][0]
        assert listed["last_run"]["id"] == str(run.id)

    def test_member_cannot_see_runs_of_a_workspace_rule_items_they_cannot_see(
        self, admin, make_user, workspace, project, issue, rules_url
    ):
        from plane.db.models import Project, ProjectMember

        private = Project.objects.create(
            name="Secret", identifier="SEC", workspace=workspace, created_by=admin[0], network=0
        )
        ProjectMember.objects.create(project=private, member=admin[0], role=20, is_active=True)
        hidden = make_issue(private, "Acquisition talks")
        _, outsider = make_user(MEMBER, workspace=workspace, project=project)
        rule = make_rule(
            workspace=workspace,
            owner=admin[0],
            trigger_type="manual",
            actions=[{"type": "set_priority", "config": {"priority": "low"}}],
        )
        seen = engine.start_manual(rule, admin[0], issue)
        unseen = engine.start_manual(rule, admin[0], hidden)
        assert str(unseen.project_id) == str(private.id)
        res = outsider.get(rules_url(None, f"{rule.id}/runs/"))
        assert res.status_code == 200 and [row["id"] for row in res.data["results"]] == [str(seen.id)]
        assert outsider.get(rules_url(None, f"{rule.id}/runs/{unseen.id}/")).status_code == 404
        assert outsider.get(rules_url(None, f"{rule.id}/runs/{seen.id}/")).status_code == 200
        # A member of the private project sees both.
        res = admin[1].get(rules_url(None, f"{rule.id}/runs/"))
        assert {row["id"] for row in res.data["results"]} == {str(seen.id), str(unseen.id)}


@pytest.mark.contract
class TestLostTasks:
    def test_a_running_run_is_left_to_its_worker_until_it_is_stale(self, admin, issue, project, eager):
        rule = make_rule(project, owner=admin[0], trigger_type="manual", actions=SET_HIGH)
        run = AutomationRun.objects.create(
            rule=rule,
            workspace=project.workspace,
            project=project,
            issue=issue,
            event_id="manual:x",
            trigger_type="manual",
            event={
                "id": "manual:x",
                "kind": "manual",
                "issue_id": str(issue.id),
                "workspace_id": str(project.workspace_id),
            },
            status=RunStatus.RUNNING,
            attempts=1,
        )
        assert engine.execute(run.id).status == RunStatus.RUNNING  # another worker has it
        AutomationRun.objects.filter(pk=run.pk).update(updated_at=timezone.now() - timedelta(minutes=10))
        with eager.flow():
            assert engine.recover_stale_runs() == 1
        run.refresh_from_db()
        issue.refresh_from_db()
        assert run.status == RunStatus.SUCCEEDED and run.attempts == 2 and issue.priority == "high"

    def test_a_queued_run_whose_message_was_lost_is_queued_again(self, admin, issue, project, eager):
        rule = make_rule(project, owner=admin[0], trigger_type="manual", actions=SET_HIGH)
        [run] = [
            engine._record(
                rule,
                {
                    "id": "manual:y",
                    "kind": "manual",
                    "issue_id": str(issue.id),
                    "workspace_id": str(project.workspace_id),
                },
            )
        ]
        assert engine.recover_stale_runs() == 0  # just queued
        AutomationRun.objects.filter(pk=run.pk).update(updated_at=timezone.now() - timedelta(minutes=10))
        with eager.flow():
            assert engine.recover_stale_runs() == 1
        run.refresh_from_db()
        assert run.status == RunStatus.SUCCEEDED


@pytest.mark.contract
class TestProjectGone:
    def test_schedule_of_an_archived_project_does_not_run(self, admin, project, eager):
        rule = make_rule(
            project,
            owner=admin[0],
            trigger_type="schedule",
            trigger_config={"cron": "* * * * *", "timezone": "UTC"},
            actions=[{"type": "create_work_item", "config": {"name": "tick"}}],
        )
        type(project).objects.filter(pk=project.pk).update(archived_at=timezone.now())
        with eager.flow():
            assert engine.run_due_schedules(now=rule.next_run_at + timedelta(seconds=1)) == 0

    def test_queued_run_of_a_deleted_project_is_skipped(self, admin, issue, project):
        rule = make_rule(project, owner=admin[0], trigger_type="manual", actions=SET_HIGH)
        run = engine._record(rule, {"id": "manual:z", "kind": "manual", "workspace_id": str(project.workspace_id)})
        type(project).objects.filter(pk=project.pk).update(deleted_at=timezone.now())
        run = engine.execute(run.id)
        assert run.status == RunStatus.SKIPPED and "archived or deleted" in run.error
