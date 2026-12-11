# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Review checks: the beat with two real workers at once, the reconcile pass through a burst bigger than one pass,
the `issue_activity` hook's cost and isolation, customer data kept from members on every endpoint, and replay =
incremental over random sequences of real changes."""

import json
import random
import threading
from datetime import datetime, timedelta, timezone
from unittest import mock

import pytest
from django.db import connection, connections, transaction
from freezegun import freeze_time

from plane.db.models import IssueActivity, ProjectMember
from plane.sla import clock, services
from plane.sla import tasks as sla_tasks
from plane.sla.models import SLAEvent, SLATimer
from plane.sla.policies import calendar_for
from plane.tests.contract.automation.conftest import update_issue

from plane.tests.contract.sla.conftest import (
    GUEST,
    MEMBER,
    link,
    make_issue,
    make_policy,
    make_request,
    session_for,
)

UTC = timezone.utc
T0 = datetime(2026, 1, 5, 9, 0, tzinfo=UTC)  # a Monday
H = timedelta(hours=1)
M = timedelta(minutes=1)


def comment(client, issue, text="On it"):
    return client.post(
        f"/api/v1/workspaces/{issue.workspace.slug}/projects/{issue.project_id}/work-items/{issue.id}/comments/",
        {"comment_html": f"<p>{text}</p>"},
        format="json",
    )


# --------------------------------------------------------------------------- two workers


@pytest.mark.contract
@pytest.mark.django_db(transaction=True)
class TestBeatWithTwoWorkers:
    @pytest.fixture
    def due(self, workspace, project, states, customer):
        make_policy(workspace, first_response_minutes=60, resolution_minutes=240)
        issue = make_issue(project, state=states["todo"])
        sent = []
        lock = threading.Lock()

        def emit(event_id):
            with lock:
                sent.append(str(event_id))

        with (
            mock.patch.object(sla_tasks.sync_sla_request, "delay", side_effect=services.sync_request),
            mock.patch.object(sla_tasks.emit_sla_event, "delay", side_effect=emit),
            mock.patch.object(sla_tasks.recompute_sla_timers, "delay"),
        ):
            with freeze_time(T0):
                request = make_request(customer, issue)
                services.sync_request(request.id)
            yield request, sent

    def _in_thread(self, function, results, barrier=None):
        def run():
            try:
                if barrier is not None:
                    barrier.wait(timeout=10)
                results.append(function())
            except Exception as error:  # surfaced by the assertion on results
                results.append(error)
            finally:
                connections.close_all()

        return threading.Thread(target=run)

    def test_a_timer_locked_by_another_worker_is_skipped_then_handled_once(self, due):
        request, sent = due
        timer = SLATimer.objects.get(customer_request=request)
        locked, release, results = threading.Event(), threading.Event(), []

        def hold():
            with transaction.atomic():
                SLATimer.objects.select_for_update().get(pk=timer.pk)
                locked.set()
                release.wait(timeout=10)
            return "released"

        holder = self._in_thread(hold, results)
        holder.start()
        assert locked.wait(timeout=10)
        with freeze_time(T0 + 61 * M):
            # The other worker holds the row: this one does not wait for it, nor handle it.
            assert services.check_due() == 0
            release.set()
            holder.join(timeout=10)
            assert results == ["released"]
            assert services.check_due() == 1
            assert services.check_due() == 0
        # The warning (noticed with its breach, recorded) and the breach (sent) of the first response.
        assert SLAEvent.objects.filter(timer=timer).count() == 2
        assert len(sent) == 1

    def test_two_workers_at_once_send_each_crossing_once(self, due):
        request, sent = due
        results = []
        barrier = threading.Barrier(2)
        with freeze_time(T0 + 49 * M):
            workers = [self._in_thread(services.check_due, results, barrier) for _ in range(2)]
            for worker in workers:
                worker.start()
            for worker in workers:
                worker.join(timeout=20)
        assert sorted(results) == [0, 1], results
        with freeze_time(T0 + 61 * M):
            barrier = threading.Barrier(2)
            workers = [self._in_thread(services.check_due, results, barrier) for _ in range(2)]
            for worker in workers:
                worker.start()
            for worker in workers:
                worker.join(timeout=20)
        assert sorted(results[2:]) == [0, 1], results
        timer = SLATimer.objects.get(customer_request=request)
        assert SLAEvent.objects.filter(timer=timer).count() == 2
        # Sent after commit, each once: the warning at 48 minutes and the breach at 60.
        assert len(sent) == 2 and len(set(sent)) == 2


# --------------------------------------------------------------------------- reconcile


@pytest.mark.contract
class TestReconcileBurst:
    def test_a_burst_bigger_than_a_pass_is_worked_through_and_the_cursor_moves_on(
        self, workspace, project, states, customer, flow
    ):
        from plane.nexus.models import CustomerPropertyValue

        # The fixtures were made at the real time, after this test's frozen clock: move them to before it.
        CustomerPropertyValue.all_objects.filter(customer=customer).update(created_at=T0 - H)
        make_policy(workspace, "Urgent", match={"priorities": ["urgent"]}, first_response_minutes=30)
        make_policy(workspace, "Standard")
        with freeze_time(T0), flow.run():
            requests = [make_request(customer, name=f"Request {index}") for index in range(7)]
        with freeze_time(T0 + M):
            for request in requests:
                link(request, make_issue(project, state=states["todo"], priority="urgent"))
        # Three rows per source per pass: the links are read over several passes, oldest first.
        minute = 2
        for _ in range(4):
            with freeze_time(T0 + minute * M):
                services.reconcile(limit=3)
            minute += 1
        assert {SLATimer.objects.get(customer_request=request).policy.name for request in requests} == {"Urgent"}
        # Once the burst is older than the look-back, a pass finds nothing to do (the cursor moved on)...
        counts = []
        for _ in range(12):
            with freeze_time(T0 + minute * M):
                counts.append(services.reconcile(limit=3))
            minute += 1
        assert counts[-1] == 0, counts
        # ...and a later change is picked up by the next pass.
        with freeze_time(T0 + minute * M):
            # Saved outside `flow.run()`: its own sync never runs, only the reconcile pass can make its timer.
            late = make_request(customer, name="Late")
            assert not SLATimer.objects.filter(customer_request=late).exists()
            assert services.reconcile(limit=3) >= 1
        assert SLATimer.objects.filter(customer_request=late).exists()

    def test_more_requests_than_the_inline_budget_are_queued(self, workspace, project, states, customer, flow):
        make_policy(workspace)
        with freeze_time(T0), flow.run():
            requests = [make_request(customer, name=f"Request {index}") for index in range(4)]
        queued = []
        with (
            freeze_time(T0 + M),
            mock.patch.object(sla_tasks.sync_sla_request, "delay", side_effect=lambda pk: queued.append(pk)),
        ):
            assert services.reconcile(inline=1) == 4
        assert len(queued) == 3 and {str(request.id) for request in requests} >= set(queued)


# --------------------------------------------------------------------------- the issue_activity hook


@pytest.mark.contract
class TestActivityHook:
    def test_one_query_without_policies(self, workspace, project, states, customer, django_assert_num_queries):
        issue = make_issue(project, state=states["todo"])
        with django_assert_num_queries(1):
            services.on_work_item_activity("issue.activity.updated", [], issue.id, workspace.id)

    def test_a_failing_sla_update_does_not_break_the_work_item_update(
        self, workspace, project, states, customer, admin, flow
    ):
        make_policy(workspace)
        issue = make_issue(project, state=states["todo"])
        with freeze_time(T0), flow.run():
            make_request(customer, issue)
        with (
            freeze_time(T0 + M),
            flow.run(),
            mock.patch.object(services, "_apply_to_request", side_effect=RuntimeError("SLA bug")),
        ):
            response = update_issue(admin[1], issue, {"state": str(states["in progress"].id)})
        assert response.status_code == 200
        assert IssueActivity.objects.filter(issue=issue, field="state").exists()
        # The rest of issue_activity ran (its notifications task was queued).
        assert flow.notifications.delay.called

    def test_a_database_error_does_not_spoil_the_callers_transaction(self, workspace, project, states, customer, flow):
        make_policy(workspace)
        issue = make_issue(project, state=states["todo"])
        with freeze_time(T0), flow.run():
            request = make_request(customer, issue)

        def broken(*args, **kwargs):
            with connection.cursor() as cursor:
                cursor.execute("SELECT * FROM no_such_table_for_sla")

        activity = IssueActivity(
            issue=issue, project=project, workspace=workspace, field="state", verb="updated", created_at=T0 + M
        )
        with transaction.atomic(), mock.patch.object(services, "_apply_to_request", side_effect=broken):
            services.on_work_item_activity("issue.activity.updated", [activity], issue.id, workspace.id)
            # Still usable.
            assert SLATimer.objects.filter(customer_request=request).count() == 1


# --------------------------------------------------------------------------- customer data and members


@pytest.mark.contract
class TestNoCustomerDataForMembers:
    @pytest.fixture
    def setup(self, workspace, project, states, customer, member, flow):
        make_policy(workspace)
        issue = make_issue(project, state=states["todo"])
        with freeze_time(T0), flow.run():
            request = make_request(customer, issue, name="Very secret request")
        return issue, request

    def test_member_endpoints(self, workspace, project, member, setup):
        issue, request = setup
        timer = SLATimer.objects.get(customer_request=request)
        base = f"workspaces/{workspace.slug}"
        readable = [
            f"{base}/sla-policies/",
            f"{base}/projects/{project.id}/work-items/{issue.id}/sla/",
            f"{base}/projects/{project.id}/sla-badges/?work_item_ids={issue.id}",
        ]
        refused = [
            f"{base}/sla/timers/",
            f"{base}/sla/timers/{timer.id}/",
            f"{base}/sla/report/",
            f"{base}/sla/report/export/",
        ]
        session = session_for(member[0])
        with freeze_time(T0 + 30 * M):
            for client, prefix in ((member[1], "/api/v1/"), (session, "/api/")):
                for path in readable:
                    response = client.get(prefix + path)
                    assert response.status_code == 200, path
                    text = json.dumps(response.data, default=str)
                    assert "ACME" not in text and request.name not in text, path
                for path in refused:
                    assert client.get(prefix + path).status_code == 403, path

    def test_guest_gets_nothing(self, workspace, project, guest, setup):
        issue, request = setup
        timer = SLATimer.objects.get(customer_request=request)
        base = f"/api/v1/workspaces/{workspace.slug}"
        for path in (
            f"{base}/sla-policies/",
            f"{base}/projects/{project.id}/work-items/{issue.id}/sla/",
            f"{base}/projects/{project.id}/sla-badges/?work_item_ids={issue.id}",
            f"{base}/sla/timers/",
            f"{base}/sla/timers/{timer.id}/",
            f"{base}/sla/report/",
            f"{base}/sla/report/export/",
        ):
            assert guest[1].get(path).status_code == 403, path

    def test_a_project_guest_who_is_a_workspace_member(self, workspace, project, make_user, setup):
        issue, _request = setup
        user, client = make_user(MEMBER, workspace=workspace)
        ProjectMember.objects.create(project=project, member=user, role=GUEST, is_active=True)
        base = f"/api/v1/workspaces/{workspace.slug}/projects/{project.id}"
        assert client.get(f"{base}/work-items/{issue.id}/sla/").status_code == 404
        assert client.get(f"{base}/sla-badges/?work_item_ids={issue.id}").status_code == 404


# --------------------------------------------------------------------------- replay = incremental, randomly


def _clock_fields(timer):
    names = ["paused", "closed", "reopened_count", "policy_id", "issue_id", "checkpoint_at", "next_check_at"]
    for prefix in ("fr", "res"):
        names += [
            f"{prefix}_{name}"
            for name in (
                "target",
                "elapsed",
                "stopped_at",
                "warn_at",
                "due_at",
                "warned_at",
                "breached_at",
                "warning_sent",
                "breach_sent",
            )
        ]
    return {name: getattr(timer, name) for name in names}


CALENDARS = [
    {"use_business_hours": False},
    {
        "use_business_hours": True,
        "timezone": "Europe/Berlin",
        "business_hours": [{"weekday": day, "start": "09:00", "end": "17:00"} for day in range(5)],
        "holidays": ["2026-04-03", "2026-04-06"],
    },
    {
        "use_business_hours": True,
        "timezone": "America/New_York",
        "business_hours": [{"weekday": day, "start": "08:00", "end": "12:00"} for day in range(6)]
        + [{"weekday": day, "start": "13:00", "end": "20:00"} for day in range(5)],
    },
    {
        "use_business_hours": True,
        "timezone": "Australia/Lord_Howe",
        "business_hours": [{"weekday": day, "start": "00:00", "end": "24:00"} for day in (0, 1, 2, 3, 6)],
    },
]


@pytest.mark.contract
class TestReplayEqualsIncrementalRandomly:
    @pytest.mark.parametrize("seed", range(6))
    def test_random_changes(self, seed, workspace, project, states, customer, admin, member, guest, flow):
        rng = random.Random(seed)
        make_policy(
            workspace,
            first_response_minutes=rng.choice([30, 60, 240]),
            resolution_minutes=rng.choice([120, 480, 1440]),
            warning_percent=rng.choice([50, 80, 90]),
            **rng.choice(CALENDARS),
        )
        # Around the spring DST changes (New York 8 March, Berlin 29 March, Lord Howe 5 April 2026) or in winter.
        start = rng.choice(
            [
                T0,
                datetime(2026, 3, 6, 15, tzinfo=UTC),
                datetime(2026, 3, 27, 14, tzinfo=UTC),
                datetime(2026, 4, 3, 13, tzinfo=UTC),
            ]
        )
        issue = make_issue(project, state=states["todo"])
        with freeze_time(start), flow.run():
            request = make_request(customer, issue)
        now = start
        names = list(states)
        for _ in range(rng.randint(4, 10)):
            now += timedelta(minutes=rng.randint(5, 600))
            step = rng.choice(["state", "state", "state", "comment", "guest_comment", "check"])
            with freeze_time(now), flow.run():
                if step == "state":
                    update_issue(admin[1], issue, {"state": str(states[rng.choice(names)].id)})
                elif step == "comment":
                    comment(member[1], issue)
                elif step == "guest_comment":
                    comment(guest[1], issue)
                else:
                    services.check_due()
        end = now + timedelta(minutes=rng.randint(0, 600))
        timer = SLATimer.objects.select_related("policy").get(customer_request=request)
        calendar = calendar_for(timer.policy)
        clock.advance(timer, end, calendar)
        clock.project(timer, calendar, timer.policy.warning_percent)
        incremental = _clock_fields(timer)
        services.sync_request(request.id, force=True, now=end)
        replayed = _clock_fields(SLATimer.objects.get(customer_request=request))
        assert replayed == incremental
