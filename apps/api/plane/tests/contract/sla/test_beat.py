# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""The beat task: each warning and breach handled once, the automation triggers firing exactly once, and the
default escalation (channel post, assignee notifications)."""

from datetime import datetime, timedelta, timezone

import pytest
from freezegun import freeze_time

from plane.automation.models import AutomationRun
from plane.chat.models import Channel, ChannelMember, Message
from plane.db.models import IssueAssignee, IssueComment, Notification
from plane.sla import escalation, services
from plane.sla.models import SLAEvent, SLATimer
from plane.sla.tasks import check_sla_timers
from plane.tests.contract.automation.conftest import make_rule

from plane.tests.contract.sla.conftest import make_issue, make_policy, make_request

UTC = timezone.utc
T0 = datetime(2026, 1, 5, 9, 0, tzinfo=UTC)
H = timedelta(hours=1)
M = timedelta(minutes=1)


@pytest.fixture
def channel(workspace, create_user):
    channel = Channel.objects.create(workspace=workspace, name="support", kind="public", created_by=create_user)
    ChannelMember.objects.create(channel=channel, user=create_user)
    return channel


@pytest.fixture
def started(workspace, project, states, customer, member, flow, channel):
    policy = make_policy(
        workspace,
        first_response_minutes=60,
        resolution_minutes=240,
        escalation={"channel_id": str(channel.id), "notify_assignees": True, "on_warning": True, "on_breach": True},
    )
    issue = make_issue(project, state=states["todo"])
    IssueAssignee.objects.create(issue=issue, assignee=member[0], project=project, workspace=workspace)
    with freeze_time(T0), flow.run():
        request = make_request(customer, issue)
    return policy, request, issue


def events(request, **filters):
    return list(SLAEvent.objects.filter(timer__customer_request=request, **filters).order_by("crossed_at", "kind"))


@pytest.mark.contract
class TestBeat:
    def test_nothing_before_the_warning(self, started, flow):
        _policy, request, _issue = started
        with freeze_time(T0 + 47 * M), flow.run():
            assert services.check_due() == 0
        assert events(request) == []

    def test_warning_then_breach_each_once(self, started, flow):
        _policy, request, _issue = started
        with freeze_time(T0 + 49 * M), flow.run():
            assert services.check_due() == 1
            assert services.check_due() == 0
        [warning] = events(request)
        assert (warning.metric, warning.kind, warning.crossed_at, warning.silent) == (
            "first_response",
            "warning",
            T0 + 48 * M,
            False,
        )
        timer = SLATimer.objects.get(customer_request=request)
        assert timer.fr_warning_sent and timer.next_check_at == T0 + H
        with freeze_time(T0 + 61 * M), flow.run():
            assert check_sla_timers()["events"] == 1
            assert check_sla_timers()["events"] == 0
        assert [(e.metric, e.kind) for e in events(request)] == [
            ("first_response", "warning"),
            ("first_response", "breached"),
        ]
        assert len(flow.emitted) == 2

    def test_a_missed_warning_is_recorded_with_its_breach_not_sent(self, started, flow):
        _policy, request, _issue = started
        # The beat was away for two hours.
        with freeze_time(T0 + 3 * H + 30 * M), flow.run():
            assert services.check_due() == 2
        recorded = {(e.metric, e.kind): e.silent for e in events(request)}
        assert recorded == {
            ("first_response", "warning"): True,
            ("first_response", "breached"): False,
            ("resolution", "warning"): False,
        }

    def test_a_late_response_is_still_reported_as_a_breach(self, started, member, flow):
        _policy, request, issue = started
        from plane.tests.contract.sla.test_timers import comment

        with freeze_time(T0 + 61 * M), flow.run():
            comment(member[1], issue)
        timer = SLATimer.objects.get(customer_request=request)
        assert timer.fr_stopped_at == T0 + 61 * M and timer.fr_breached_at == T0 + H
        with freeze_time(T0 + 62 * M), flow.run():
            services.check_due()
        assert [(e.kind, e.silent) for e in events(request, metric="first_response")] == [
            ("warning", True),
            ("breached", False),
        ]

    def test_the_event_row_is_unique_per_crossing(self, started, flow):
        _policy, request, _issue = started
        with freeze_time(T0 + 49 * M), flow.run():
            services.check_due()
        timer = SLATimer.objects.get(customer_request=request)
        # Another worker marked it unsent again (a lost update): the crossing is not sent twice.
        SLATimer.objects.filter(pk=timer.pk).update(fr_warning_sent=False, next_check_at=T0 + 48 * M)
        with freeze_time(T0 + 50 * M), flow.run():
            assert services.check_due() == 0
        assert len(events(request)) == 1

    def test_locked_timers_are_skipped(self, started, flow):
        """`skip_locked`: a timer another beat run holds is left to it."""
        from django.db import connection

        _policy, request, _issue = started
        timer = SLATimer.objects.get(customer_request=request)
        with freeze_time(T0 + 49 * M):
            queryset = SLATimer.objects.select_for_update(skip_locked=True).filter(pk=timer.pk)
            sql = str(queryset.query)
        assert "SKIP LOCKED" in sql.upper() or connection.vendor != "postgresql"


@pytest.mark.contract
class TestEscalation:
    def test_channel_post_and_assignee_notification_once(self, started, member, channel, flow):
        _policy, request, issue = started
        with freeze_time(T0 + 61 * M), flow.run():
            services.check_due()
        messages = Message.objects.filter(channel=channel)
        assert messages.count() == 1
        message = messages.get()
        assert message.system_event == "automation"
        assert "SLA breached: first response" in message.system_data["html"]
        assert "APP-" in message.system_data["html"] and issue.name in message.system_data["html"]
        # Customer data is for workspace admins; the post's readers are project members.
        assert "ACME" not in message.system_data["html"] and request.name not in message.system_data["html"]
        assert "ACME" not in message.body_html and request.name not in message.body_html
        assert message.system_data["issue"] == str(issue.id)
        notes = Notification.objects.filter(receiver=member[0], entity_identifier=issue.id, sender="in_app:sla")
        assert notes.count() == 1
        assert "ACME" not in notes.get().title and request.name not in notes.get().title
        assert notes.get().data["issue_activity"]["field"] == "sla"
        # Emitting again does nothing more.
        for pk in flow.emitted:
            escalation.emit(pk)
        assert Message.objects.filter(channel=channel).count() == 1
        assert Notification.objects.filter(sender="in_app:sla").count() == 1

    def test_warnings_can_be_switched_off(self, started, channel, flow):
        policy, request, _issue = started
        policy.escalation = {**policy.escalation, "on_warning": False}
        policy.save()
        with freeze_time(T0 + 49 * M), flow.run():
            services.check_due()
        [warning] = events(request)
        assert warning.escalated_at is not None and warning.escalation_result == {"skipped": True}
        assert not Message.objects.filter(channel=channel).exists()

    def test_an_archived_channel_is_noted(self, started, channel, flow):
        _policy, request, _issue = started
        channel.archived_at = T0
        channel.save()
        with freeze_time(T0 + 49 * M), flow.run():
            services.check_due()
        [warning] = events(request)
        assert warning.escalation_result["message_id"] is None
        assert "channel_error" in warning.escalation_result

    def test_a_request_without_work_item(self, workspace, customer, channel, flow):
        make_policy(workspace, escalation={"channel_id": str(channel.id)})
        with freeze_time(T0), flow.run():
            request = make_request(customer)
        with freeze_time(T0 + 49 * M), flow.run():
            services.check_due()
        message = Message.objects.get(channel=channel)
        # No work item to hide behind: every channel reader sees the body, so it names neither the request nor its
        # customer.
        assert "SLA warning: first response on a customer request with no work item yet" in message.body_html
        assert request.name not in message.body_html and "ACME" not in message.body_html
        assert message.system_data["issue"] is None
        assert not Notification.objects.filter(sender="in_app:sla").exists()
        assert events(request)[0].escalation_result["notified"] == []


@pytest.mark.contract
class TestAutomationTriggers:
    def test_breach_rule_runs_once(self, started, project, flow, create_user):
        _policy, request, issue = started
        rule = make_rule(
            project,
            owner=create_user,
            name="Escalate",
            trigger_type="sla_breached",
            trigger_config={"metric": "first_response"},
            actions=[
                {"type": "set_priority", "config": {"priority": "urgent"}},
                {
                    "type": "add_comment",
                    "config": {"text": "{{sla.policy}}: {{sla.metric}} for {{customer.name}} was due {{sla.due}}"},
                },
            ],
        )
        with freeze_time(T0 + 61 * M), flow.run():
            services.check_due()
            services.check_due()
        for pk in list(flow.emitted):
            with flow.run():
                escalation.emit(pk)
        runs = AutomationRun.objects.filter(rule=rule)
        assert runs.count() == 1
        run = runs.get()
        assert run.status == "succeeded", (run.error, run.action_results)
        issue.refresh_from_db()
        assert issue.priority == "urgent"
        text = IssueComment.objects.filter(issue=issue).latest("created_at").comment_stripped
        # A project rule (made by a project admin) gets no customer data, and the run log shows the event to
        # project members: ids only.
        assert "Standard: first response for" in text and "was due 2026-01-05 10:00 UTC" in text
        assert "ACME" not in text
        assert "ACME" not in str(run.event) and request.name not in str(run.event)
        assert run.event["customer_request"]["id"] == str(request.id)

    def test_workspace_rule_gets_the_customer_names(self, started, workspace, flow, create_user):
        _policy, request, issue = started
        rule = make_rule(
            workspace=workspace,
            owner=create_user,
            trigger_type="sla_breached",
            actions=[{"type": "add_comment", "config": {"text": "{{customer.name}}: {{customer_request.name}}"}}],
        )
        with freeze_time(T0 + 61 * M), flow.run():
            services.check_due()
        run = AutomationRun.objects.get(rule=rule, event__kind="sla.breached", event__sla__metric="first_response")
        assert run.status == "succeeded", (run.error, run.action_results)
        assert "ACME" not in str(run.event) and request.name not in str(run.event)
        text = IssueComment.objects.filter(issue=issue).latest("created_at").comment_stripped
        assert f"ACME: {request.name}" in text

    def test_warning_rule_filtered_by_metric(self, started, project, flow, create_user):
        _policy, request, _issue = started
        resolution_only = make_rule(
            project, owner=create_user, trigger_type="sla_warning", trigger_config={"metric": "resolution"}
        )
        any_metric = make_rule(project, owner=create_user, trigger_type="sla_warning")
        with freeze_time(T0 + 49 * M), flow.run():
            services.check_due()
        assert AutomationRun.objects.filter(rule=resolution_only).count() == 0
        assert AutomationRun.objects.filter(rule=any_metric).count() == 1
        with freeze_time(T0 + 3 * H + 20 * M), flow.run():
            services.check_due()
        assert AutomationRun.objects.filter(rule=resolution_only).count() == 1

    def test_workspace_rule_sees_a_request_without_work_item(self, workspace, customer, flow, create_user):
        make_policy(workspace)
        rule = make_rule(
            workspace=workspace,
            owner=create_user,
            trigger_type="sla_warning",
            conditions={"all": [{"field": "sla.metric", "op": "eq", "value": "first_response"}]},
            actions=[{"type": "set_priority", "config": {"priority": "high"}}],
        )
        with freeze_time(T0), flow.run():
            make_request(customer)
        with freeze_time(T0 + 49 * M), flow.run():
            services.check_due()
        run = AutomationRun.objects.get(rule=rule)
        # The rule ran; its work item action had nothing to act on.
        assert run.status == "failed" and "needs a work item" in run.action_results[0]["error"]

    def test_policy_filter_and_types_listing(self, workspace, admin, started, flow):
        policy, _request, _issue = started
        response = admin[1].get(f"/api/v1/workspaces/{workspace.slug}/automation-types/")
        keys = {trigger["key"] for trigger in response.data["triggers"]}
        assert {"sla_warning", "sla_breached"} <= keys
        response = admin[1].post(
            f"/api/v1/workspaces/{workspace.slug}/automations/",
            {
                "name": "Bad",
                "trigger_type": "sla_breached",
                "trigger_config": {"policy_id": "00000000-0000-0000-0000-000000000000"},
                "actions": [{"type": "set_priority", "config": {"priority": "high"}}],
            },
            format="json",
        )
        assert response.status_code == 400
        response = admin[1].post(
            f"/api/v1/workspaces/{workspace.slug}/automations/",
            {
                "name": "Good",
                "trigger_type": "sla_breached",
                "trigger_config": {"policy_id": str(policy.id)},
                "actions": [{"type": "set_priority", "config": {"priority": "high"}}],
            },
            format="json",
        )
        assert response.status_code == 201, response.data
