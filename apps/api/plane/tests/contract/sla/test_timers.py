# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Timers through the real code paths: requests made and linked, state changes and comments through the public API
(`issue_activity` runs), policy matching and changes, reopening, archiving, deleting, and replay = incremental."""

from datetime import datetime, timedelta, timezone

import pytest
from freezegun import freeze_time

from plane.db.models import IssueActivity
from plane.nexus.models import CustomerWorkItem
from plane.sla import services
from plane.sla.models import SLAEvent, SLATimer
from plane.tests.contract.automation.conftest import update_issue

from plane.tests.contract.sla.conftest import ADMIN, link, make_issue, make_policy, make_request

UTC = timezone.utc
T0 = datetime(2026, 1, 5, 9, 0, tzinfo=UTC)  # a Monday
H = timedelta(hours=1)
M = timedelta(minutes=1)


def timer_of(request):
    return SLATimer.objects.get(customer_request=request)


def comment(client, issue, text="On it"):
    return client.post(
        f"/api/v1/workspaces/{issue.workspace.slug}/projects/{issue.project_id}/work-items/{issue.id}/comments/",
        {"comment_html": f"<p>{text}</p>"},
        format="json",
    )


def fields(timer):
    names = ["paused", "closed", "reopened_count", "policy_id", "issue_id", "next_check_at"]
    for prefix in ("fr", "res"):
        names += [
            f"{prefix}_{name}"
            for name in ("target", "elapsed", "stopped_at", "warn_at", "due_at", "warned_at", "breached_at")
        ]
    return {name: getattr(timer, name) for name in names}


@pytest.mark.contract
class TestStart:
    def test_a_request_gets_a_timer_through_the_api(self, workspace, project, states, customer, admin, flow):
        make_policy(workspace)
        issue = make_issue(project, state=states["todo"])
        with freeze_time(T0), flow.run():
            response = admin[1].post(
                f"/api/v1/workspaces/{workspace.slug}/customers/{customer.id}/requests/",
                {"name": "Export fails", "work_item_ids": [str(issue.id)]},
                format="json",
            )
        assert response.status_code == 201, response.data
        timer = SLATimer.objects.get(customer_request_id=response.data["id"])
        assert timer.issue_id == issue.id and timer.project_id == project.id
        assert timer.policy.name == "Standard"
        assert timer.started_at == T0
        assert timer.fr_due_at == T0 + H and timer.fr_warn_at == T0 + 48 * M
        assert timer.res_due_at == T0 + 4 * H
        assert timer.next_check_at == T0 + 48 * M

    def test_no_policy_no_timer(self, workspace, customer, flow):
        with flow.run():
            request = make_request(customer)
        assert not SLATimer.objects.filter(customer_request=request).exists()

    def test_requests_resolved_before_the_first_policy_get_none(self, workspace, project, states, customer, flow):
        done = make_request(customer, make_issue(project, state=states["done"]))
        open_ = make_request(customer, make_issue(project, state=states["todo"]))
        with flow.run():
            make_policy(workspace)
            services.queue_recompute(workspace.id)
        assert not SLATimer.objects.filter(customer_request=done).exists()
        assert SLATimer.objects.filter(customer_request=open_).exists()


@pytest.mark.contract
class TestMatching:
    def test_first_matching_policy_in_order(self, workspace, tier, customer, other_customer, flow):
        prop, options = tier
        gold = make_policy(
            workspace, "Gold", match={"customer_properties": [{"property_id": str(prop.id), "values": ["gold"]}]}
        )
        standard = make_policy(workspace, "Standard")
        with flow.run():
            acme = make_request(customer)
            globex = make_request(other_customer)
        assert timer_of(acme).policy == gold
        assert timer_of(globex).policy == standard
        # Reordered: Standard first, which matches everything.
        from plane.sla.serializers import reorder_policies

        with flow.run():
            reorder_policies(workspace, [str(standard.id), str(gold.id)])
        assert timer_of(acme).policy == standard

    def test_option_matched_by_id(self, workspace, tier, customer, flow):
        prop, options = tier
        gold = make_policy(
            workspace,
            "Gold",
            match={"customer_properties": [{"property_id": str(prop.id), "values": [str(options["Gold"].id)]}]},
        )
        with flow.run():
            request = make_request(customer)
        assert timer_of(request).policy == gold

    def test_customer_ids(self, workspace, customer, other_customer, flow):
        only = make_policy(workspace, "ACME only", match={"customer_ids": [str(customer.id)]})
        with flow.run():
            acme, globex = make_request(customer), make_request(other_customer)
        assert timer_of(acme).policy == only
        assert timer_of(globex).policy is None

    def test_priority_policy_applies_once_an_item_is_linked(self, workspace, project, states, customer, flow):
        urgent = make_policy(workspace, "Urgent", match={"priorities": ["urgent"]}, first_response_minutes=30)
        with freeze_time(T0), flow.run():
            request = make_request(customer)
        assert timer_of(request).policy is None
        with freeze_time(T0 + 10 * M):
            link(request, make_issue(project, state=states["todo"], priority="urgent"))
            services.reconcile()
        timer = timer_of(request)
        assert timer.policy == urgent
        # The clock counts from the request's creation, not from the link.
        assert timer.fr_due_at == T0 + 30 * M

    def test_a_priority_change_rechooses_the_policy(self, workspace, project, states, customer, admin, flow):
        make_policy(workspace, "Urgent", match={"priorities": ["urgent"]}, first_response_minutes=15)
        make_policy(workspace, "Standard")
        issue = make_issue(project, state=states["todo"], priority="low")
        with freeze_time(T0), flow.run():
            request = make_request(customer, issue)
        assert timer_of(request).policy.name == "Standard"
        with freeze_time(T0 + 5 * M), flow.run():
            assert update_issue(admin[1], issue, {"priority": "urgent"}).status_code == 200
        timer = timer_of(request)
        assert timer.policy.name == "Urgent" and timer.fr_due_at == T0 + 15 * M

    def test_a_tier_change_is_noticed_by_reconcile(self, workspace, tier, customer, flow):
        prop, options = tier
        make_policy(
            workspace, "Gold", match={"customer_properties": [{"property_id": str(prop.id), "values": ["Gold"]}]}
        )
        make_policy(workspace, "Standard")
        with freeze_time(T0), flow.run():
            request = make_request(customer)
        assert timer_of(request).policy.name == "Gold"
        with freeze_time(T0 + M):
            from plane.nexus.models import CustomerPropertyValue

            CustomerPropertyValue.objects.filter(customer=customer).update(deleted_at=T0 + M)
            CustomerPropertyValue.objects.create(
                workspace=workspace,
                customer=customer,
                property=prop,
                value=str(options["Silver"].id),
                value_option=options["Silver"],
            )
            services.reconcile()
        assert timer_of(request).policy.name == "Standard"


@pytest.mark.contract
class TestResponses:
    @pytest.fixture
    def started(self, workspace, project, states, customer, flow):
        make_policy(workspace)
        issue = make_issue(project, state=states["todo"])
        with freeze_time(T0), flow.run():
            request = make_request(customer, issue, created_by=None)
        return request, issue

    def test_a_member_comment_is_the_first_response(self, started, member, flow):
        request, issue = started
        with freeze_time(T0 + 20 * M), flow.run():
            assert comment(member[1], issue).status_code == 201
        timer = timer_of(request)
        assert timer.fr_stopped_at == T0 + 20 * M and timer.fr_elapsed == 20 * M
        assert timer.fr_due_at is None

    def test_a_state_change_by_a_member_is_a_response(self, started, member, states, flow):
        request, issue = started
        with freeze_time(T0 + 30 * M), flow.run():
            assert update_issue(member[1], issue, {"state": str(states["in progress"].id)}).status_code == 200
        assert timer_of(request).fr_stopped_at == T0 + 30 * M

    def test_the_requester_does_not_answer_themselves(self, workspace, project, states, customer, member, flow):
        make_policy(workspace)
        issue = make_issue(project, state=states["todo"])
        with freeze_time(T0), flow.run():
            request = make_request(customer, issue, created_by=member[0])
        with freeze_time(T0 + 10 * M), flow.run():
            comment(member[1], issue)
        assert timer_of(request).fr_stopped_at is None

    @pytest.mark.parametrize("who", ["guest", "bot", "outsider"])
    def test_guests_bots_and_outsiders_do_not_count(self, started, guest, make_user, workspace, project, who):
        request, issue = started
        if who == "guest":
            actor = guest[0]
        elif who == "bot":
            actor, _client = make_user(ADMIN, workspace=workspace, project=project)
            actor.is_bot = True
            actor.save()
        else:
            actor, _client = make_user(ADMIN)
        with freeze_time(T0 + 10 * M):
            activity = IssueActivity.objects.create(
                issue=issue, project=project, workspace=workspace, field="comment", verb="created", actor=actor
            )
            # Both ways: as it happens, and replayed.
            services.on_work_item_activity("comment.activity.created", [activity], issue.id, workspace.id)
            assert timer_of(request).fr_stopped_at is None
            services.sync_request(request.id, force=True)
            assert timer_of(request).fr_stopped_at is None

    def test_a_comment_on_a_second_linked_item_counts(self, started, project, states, member, flow):
        request, _issue = started
        second = make_issue(project, name="Second", state=states["todo"])
        with freeze_time(T0 + 5 * M):
            link(request, second)
        with freeze_time(T0 + 15 * M), flow.run():
            comment(member[1], second)
        timer = timer_of(request)
        assert timer.fr_stopped_at == T0 + 15 * M
        # The primary item is still the first one linked.
        assert timer.issue_id == _issue.id


@pytest.mark.contract
class TestStates:
    @pytest.fixture
    def started(self, workspace, project, states, customer, flow):
        make_policy(workspace)
        issue = make_issue(project, state=states["todo"])
        with freeze_time(T0), flow.run():
            request = make_request(customer, issue)
        return request, issue

    def test_pause_resume_and_resolve(self, started, admin, states, flow):
        request, issue = started
        client = admin[1]
        with freeze_time(T0 + H), flow.run():
            update_issue(client, issue, {"state": str(states["waiting on customer"].id)})
        timer = timer_of(request)
        assert timer.paused and timer.res_due_at is None and timer.res_elapsed == H
        with freeze_time(T0 + 5 * H), flow.run():
            update_issue(client, issue, {"state": str(states["in progress"].id)})
        timer = timer_of(request)
        assert not timer.paused and timer.res_due_at == T0 + 8 * H
        with freeze_time(T0 + 6 * H), flow.run():
            update_issue(client, issue, {"state": str(states["done"].id)})
        timer = timer_of(request)
        assert timer.closed and timer.res_stopped_at == T0 + 6 * H and timer.res_elapsed == 2 * H
        assert timer.res_breached_at is None
        # The first response (the state change at +1h) met its target exactly; the warning it passed on the way is
        # recorded by the beat without being sent, and then nothing is left to check.
        with freeze_time(T0 + 6 * H), flow.run():
            assert services.check_due() == 0
        timer = timer_of(request)
        assert timer.fr_stopped_at == T0 + H and timer.fr_breached_at is None and timer.next_check_at is None
        assert [(e.kind, e.silent) for e in SLAEvent.objects.filter(timer=timer)] == [("warning", True)]

    def test_reopened_keeps_the_resolution_time(self, started, admin, states, flow):
        request, issue = started
        client = admin[1]
        with freeze_time(T0 + 3 * H), flow.run():
            update_issue(client, issue, {"state": str(states["done"].id)})
        with freeze_time(T0 + 24 * H), flow.run():
            update_issue(client, issue, {"state": str(states["todo"].id)})
        timer = timer_of(request)
        assert not timer.closed and timer.reopened_count == 1
        assert timer.res_elapsed == 3 * H and timer.res_due_at == T0 + 25 * H

    def test_cancelled_resolves(self, started, admin, states, flow):
        request, issue = started
        with freeze_time(T0 + H), flow.run():
            update_issue(admin[1], issue, {"state": str(states["cancelled"].id)})
        assert timer_of(request).closed

    def test_archived_request_closes(self, started, flow):
        request, _issue = started
        with freeze_time(T0 + 2 * H), flow.run():
            request.archived_at = T0 + 2 * H
            request.save()
        timer = timer_of(request)
        assert timer.closed and timer.res_stopped_at == T0 + 2 * H

    def test_deleted_request_drops_its_timer(self, started, admin, workspace, customer, flow):
        request, _issue = started
        with freeze_time(T0 + H):
            response = admin[1].delete(
                f"/api/v1/workspaces/{workspace.slug}/customers/{customer.id}/requests/{request.id}/"
            )
            assert response.status_code == 204
            services.reconcile()
        assert not SLATimer.objects.filter(customer_request=request).exists()

    def test_unlinking_the_primary_item_moves_to_the_next(self, started, project, states, flow):
        request, issue = started
        second = make_issue(project, name="Second", state=states["waiting on customer"])
        with freeze_time(T0 + 10 * M):
            link(request, second)
        with freeze_time(T0 + 30 * M):
            CustomerWorkItem.objects.filter(customer_request=request, issue=issue).update(deleted_at=T0 + 30 * M)
            services.reconcile()
        timer = timer_of(request)
        assert timer.issue_id == second.id
        # The second item was waiting on the customer from when it was linked.
        assert timer.paused and timer.res_elapsed == 10 * M


@pytest.mark.contract
class TestReplay:
    def test_incremental_equals_replay(self, workspace, project, states, customer, admin, member, flow):
        make_policy(
            workspace,
            use_business_hours=True,
            timezone="Europe/Berlin",
            business_hours=[{"weekday": day, "start": "09:00", "end": "17:00"} for day in range(5)],
            first_response_minutes=120,
            resolution_minutes=600,
        )
        issue = make_issue(project, state=states["todo"])
        with freeze_time(T0), flow.run():
            request = make_request(customer, issue)
        steps = [
            (2 * H, {"state": "in progress"}),
            (5 * H, {"state": "waiting on customer"}),
            (26 * H, {"state": "in progress"}),
            (30 * H, {"comment": True}),
            (50 * H, {"state": "done"}),
            (75 * H, {"state": "todo"}),
        ]
        for offset, step in steps:
            with freeze_time(T0 + offset), flow.run():
                if "state" in step:
                    update_issue(admin[1], issue, {"state": str(states[step["state"]].id)})
                else:
                    comment(member[1], issue)
        incremental = fields(timer_of(request))
        with freeze_time(T0 + 75 * H):
            services.sync_request(request.id, force=True)
        assert fields(timer_of(request)) == incremental
        assert incremental["reopened_count"] == 1
        # The admin's state change at +2h was the first response.
        assert incremental["fr_stopped_at"] == T0 + 2 * H

    def test_an_activity_older_than_the_checkpoint_replays(self, workspace, project, states, customer, flow):
        make_policy(workspace)
        issue = make_issue(project, state=states["todo"])
        with freeze_time(T0), flow.run():
            request = make_request(customer, issue)
        timer = timer_of(request)
        SLATimer.objects.filter(pk=timer.pk).update(checkpoint_at=T0 + 2 * H)
        activity = IssueActivity.objects.create(
            issue=issue,
            project=project,
            workspace=workspace,
            field="state",
            verb="updated",
            old_identifier=states["todo"].id,
            new_identifier=states["done"].id,
            actor=None,
        )
        IssueActivity.objects.filter(pk=activity.pk).update(created_at=T0 + H)
        activity.refresh_from_db()
        with freeze_time(T0 + 3 * H):
            services.on_work_item_activity("issue.activity.updated", [activity], issue.id, workspace.id)
        timer = timer_of(request)
        assert timer.closed and timer.res_stopped_at == T0 + H and timer.res_elapsed == H


@pytest.mark.contract
class TestPolicyChanges:
    def test_a_shorter_target_mid_flight_records_the_breach_silently(
        self, workspace, project, states, customer, admin, flow
    ):
        policy = make_policy(workspace)
        issue = make_issue(project, state=states["todo"])
        with freeze_time(T0), flow.run():
            request = make_request(customer, issue)
        with freeze_time(T0 + 90 * M), flow.run():
            response = admin[1].patch(
                f"/api/v1/workspaces/{workspace.slug}/sla-policies/{policy.id}/",
                {"resolution_minutes": 60},
                format="json",
            )
            assert response.status_code == 200, response.data
        timer = timer_of(request)
        assert timer.policy_version == 2
        assert timer.res_breached_at == T0 + H and timer.res_breach_sent
        assert SLAEvent.objects.filter(timer=timer, kind="breached", metric="resolution", silent=True).count() == 1
        with freeze_time(T0 + 91 * M), flow.run():
            services.check_due()
        assert not flow.emitted or all(SLAEvent.objects.get(pk=pk).metric == "first_response" for pk in flow.emitted)

    def test_a_longer_target_moves_the_due_time(self, workspace, project, states, customer, admin, flow):
        policy = make_policy(workspace)
        issue = make_issue(project, state=states["todo"])
        with freeze_time(T0), flow.run():
            request = make_request(customer, issue)
        with freeze_time(T0 + 30 * M), flow.run():
            admin[1].patch(
                f"/api/v1/workspaces/{workspace.slug}/sla-policies/{policy.id}/",
                {"resolution_minutes": 480},
                format="json",
            )
        assert timer_of(request).res_due_at == T0 + 8 * H

    def test_renaming_does_not_replay(self, workspace, project, states, customer, admin, flow):
        policy = make_policy(workspace)
        with freeze_time(T0), flow.run():
            request = make_request(customer, make_issue(project, state=states["todo"]))
        with flow.run():
            admin[1].patch(
                f"/api/v1/workspaces/{workspace.slug}/sla-policies/{policy.id}/", {"name": "Gold"}, format="json"
            )
        timer = timer_of(request)
        assert timer.policy_name == "Gold" and timer.policy_version == 1

    def test_resolved_requests_keep_their_result(self, workspace, project, states, customer, admin, flow):
        policy = make_policy(workspace)
        issue = make_issue(project, state=states["todo"])
        with freeze_time(T0), flow.run():
            request = make_request(customer, issue)
        with freeze_time(T0 + 3 * H), flow.run():
            update_issue(admin[1], issue, {"state": str(states["done"].id)})
        with freeze_time(T0 + 4 * H), flow.run():
            admin[1].patch(
                f"/api/v1/workspaces/{workspace.slug}/sla-policies/{policy.id}/",
                {"resolution_minutes": 60},
                format="json",
            )
        timer = timer_of(request)
        assert timer.res_target == 4 * H and timer.res_breached_at is None and timer.policy_version == 1

    def test_deleting_the_only_policy(self, workspace, project, states, customer, admin, flow):
        policy = make_policy(workspace)
        with freeze_time(T0), flow.run():
            request = make_request(customer, make_issue(project, state=states["todo"]))
        with flow.run():
            assert admin[1].delete(f"/api/v1/workspaces/{workspace.slug}/sla-policies/{policy.id}/").status_code == 204
        timer = timer_of(request)
        assert timer.policy is None and timer.fr_target is None and timer.next_check_at is None
