# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""The SLA endpoints on both mounts: policies CRUD with validation, timers, badges, report and CSV, and who may do
what (admin, member, guest, non-member, another workspace; personal access tokens and sessions)."""

import csv
import io
from datetime import datetime, timedelta, timezone

import pytest
from freezegun import freeze_time

from plane.chat.models import Channel
from plane.db.models import Project
from plane.sla.models import SLAPolicy, SLATimer
from plane.tests.contract.automation.conftest import update_issue

from plane.tests.contract.sla.conftest import ADMIN, MEMBER, make_issue, make_policy, make_request, session_for

UTC = timezone.utc
T0 = datetime(2026, 1, 5, 9, 0, tzinfo=UTC)
H = timedelta(hours=1)
M = timedelta(minutes=1)

VALID = {
    "name": "Gold",
    "first_response_minutes": 60,
    "resolution_minutes": 480,
    "use_business_hours": True,
    "timezone": "Europe/Berlin",
    "business_hours": [{"weekday": day, "start": "09:00", "end": "17:00"} for day in range(5)],
    "holidays": ["2026-12-25"],
    "pause_states": [{"name": "Waiting on customer", "group": "started"}],
    "warning_percent": 75,
}


def policies_url(workspace, suffix="", base="/api/v1"):
    return f"{base}/workspaces/{workspace.slug}/sla-policies/{suffix}"


def sla_url(workspace, suffix, base="/api/v1"):
    return f"{base}/workspaces/{workspace.slug}/sla/{suffix}"


@pytest.mark.contract
class TestPolicies:
    @pytest.mark.parametrize("base", ["/api/v1", "/api"])
    def test_admin_creates_reads_changes_deletes(self, workspace, create_user, admin, base, flow):
        client = admin[1] if base == "/api/v1" else session_for(create_user)
        with flow.run():
            response = client.post(policies_url(workspace, base=base), VALID, format="json")
        assert response.status_code == 201, response.data
        policy_id = response.data["id"]
        assert response.data["version"] == 1 and response.data["warning_percent"] == 75
        assert response.data["escalation"] == {
            "channel_id": None,
            "notify_assignees": True,
            "on_warning": True,
            "on_breach": True,
        }
        assert client.get(policies_url(workspace, f"{policy_id}/", base=base)).data["name"] == "Gold"
        with flow.run():
            response = client.patch(
                policies_url(workspace, f"{policy_id}/", base=base), {"resolution_minutes": 600}, format="json"
            )
        assert response.status_code == 200 and response.data["version"] == 2
        assert response.data["first_response_minutes"] == 60
        with flow.run():
            assert client.delete(policies_url(workspace, f"{policy_id}/", base=base)).status_code == 204
        assert not SLAPolicy.objects.filter(pk=policy_id).exists()

    def test_list_in_order_and_reorder(self, workspace, admin, flow):
        first, second, third = (make_policy(workspace, name) for name in ("A", "B", "C"))
        client = admin[1]
        assert [p["name"] for p in client.get(policies_url(workspace)).data] == ["A", "B", "C"]
        with flow.run():
            response = client.post(
                policies_url(workspace, "reorder/"),
                {"policy_ids": [str(third.id), str(first.id), str(second.id)]},
                format="json",
            )
        assert response.status_code == 200
        assert [p["name"] for p in client.get(policies_url(workspace)).data] == ["C", "A", "B"]
        response = client.post(
            policies_url(workspace, "reorder/"), {"policy_ids": [str(third.id), str(first.id)]}, format="json"
        )
        assert response.status_code == 400

    @pytest.mark.parametrize(
        "change, field",
        [
            ({"first_response_minutes": None, "resolution_minutes": None}, "first_response_minutes"),
            ({"first_response_minutes": 0}, "first_response_minutes"),
            ({"timezone": "Mars/Olympus"}, "business_hours"),
            ({"business_hours": []}, "business_hours"),
            ({"business_hours": [{"weekday": 0, "start": "17:00", "end": "09:00"}]}, "business_hours"),
            ({"holidays": ["2026-02-30"]}, "business_hours"),
            ({"pause_states": [{"name": "Done", "group": "completed"}]}, "pause_states[0]"),
            ({"pause_states": [{"state_id": "00000000-0000-0000-0000-000000000000"}]}, "pause_states[0]"),
            ({"match": {"priorities": ["critical"]}}, "match.priorities"),
            ({"match": {"tier": "gold"}}, "match"),
            ({"match": {"project_ids": ["00000000-0000-0000-0000-000000000000"]}}, "match.project_ids"),
            ({"match": {"customer_ids": ["not-an-id"]}}, "match.customer_ids"),
            (
                {
                    "match": {
                        "customer_properties": [
                            {"property_id": "00000000-0000-0000-0000-000000000000", "values": ["x"]}
                        ]
                    }
                },
                "match.customer_properties[0].property_id",
            ),
            ({"warning_percent": 100}, "warning_percent"),
            ({"escalation": {"channel_id": "00000000-0000-0000-0000-000000000000"}}, "escalation.channel_id"),
            ({"escalation": {"notify_assignees": "yes"}}, "escalation.notify_assignees"),
            ({"escalation": {"page": True}}, "escalation"),
            ({"colour": "red"}, "colour"),
        ],
    )
    def test_validation(self, workspace, admin, change, field):
        response = admin[1].post(policies_url(workspace), {**VALID, **change}, format="json")
        assert response.status_code == 400, response.data
        assert response.data["code"] == "INVALID_SLA_POLICY"
        assert field in response.data["errors"], response.data

    def test_other_workspace_ids_are_refused(self, workspace, admin, other_workspace, tier):
        prop, _options = tier
        other_state = other_workspace["state"]
        response = admin[1].post(
            policies_url(workspace),
            {
                **VALID,
                "pause_states": [{"state_id": str(other_state.id)}],
                "match": {"project_ids": [str(other_workspace["project"].id)]},
            },
            format="json",
        )
        assert set(response.data["errors"]) == {"pause_states[0]", "match.project_ids"}

    def test_valid_match_and_channel(self, workspace, admin, project, tier, customer, create_user, flow):
        prop, options = tier
        channel = Channel.objects.create(workspace=workspace, name="support", kind="public")
        with flow.run():
            response = admin[1].post(
                policies_url(workspace),
                {
                    **VALID,
                    "match": {
                        "customer_ids": [str(customer.id)],
                        "customer_properties": [{"property_id": str(prop.id), "values": ["Gold", "Gold"]}],
                        "priorities": ["high", "urgent"],
                        "project_ids": [str(project.id)],
                    },
                    "escalation": {"channel_id": str(channel.id), "on_warning": False},
                },
                format="json",
            )
        assert response.status_code == 201, response.data
        assert response.data["match"]["customer_properties"][0]["values"] == ["Gold"]
        assert response.data["escalation"]["channel_id"] == str(channel.id)
        # A partial escalation change keeps the channel.
        with flow.run():
            response = admin[1].patch(
                policies_url(workspace, f"{response.data['id']}/"), {"escalation": {"on_warning": True}}, format="json"
            )
        assert response.data["escalation"]["channel_id"] == str(channel.id)

    def test_private_channel_needs_membership(self, workspace, admin):
        channel = Channel.objects.create(workspace=workspace, name="secret", kind="private")
        response = admin[1].post(
            policies_url(workspace), {**VALID, "escalation": {"channel_id": str(channel.id)}}, format="json"
        )
        assert response.status_code == 400 and "escalation.channel_id" in response.data["errors"]

    def test_member_reads_but_cannot_change(self, workspace, member):
        policy = make_policy(workspace)
        client = member[1]
        assert client.get(policies_url(workspace)).status_code == 200
        assert client.get(policies_url(workspace, f"{policy.id}/")).status_code == 200
        assert client.post(policies_url(workspace), VALID, format="json").status_code == 403
        assert client.patch(policies_url(workspace, f"{policy.id}/"), {"name": "x"}, format="json").status_code == 403
        assert client.delete(policies_url(workspace, f"{policy.id}/")).status_code == 403
        assert (
            client.post(
                policies_url(workspace, "reorder/"), {"policy_ids": [str(policy.id)]}, format="json"
            ).status_code
            == 403
        )

    def test_guest_and_outsider(self, workspace, guest, make_user):
        make_policy(workspace)
        assert guest[1].get(policies_url(workspace)).status_code == 403
        assert session_for(guest[0]).get(policies_url(workspace, base="/api")).status_code == 403
        _outsider, client = make_user(ADMIN)
        assert client.get(policies_url(workspace)).status_code == 403

    def test_another_workspaces_policy_is_not_found(self, workspace, admin, other_workspace):
        theirs = make_policy(other_workspace["workspace"])
        assert admin[1].get(policies_url(workspace, f"{theirs.id}/")).status_code == 404
        assert admin[1].patch(policies_url(workspace, f"{theirs.id}/"), {"name": "x"}, format="json").status_code == 404
        assert admin[1].delete(policies_url(workspace, f"{theirs.id}/")).status_code == 404


@pytest.fixture
def two_timers(workspace, project, states, customer, other_customer, flow):
    make_policy(workspace)
    issue = make_issue(project, state=states["todo"])
    private = Project.objects.create(name="Private", identifier="PRV", workspace=workspace, network=0)
    from plane.tests.contract.sla.conftest import make_state

    private_state = make_state(private, "Todo", group="unstarted", default=True)
    hidden = make_issue(private, name="Hidden", state=private_state)
    with freeze_time(T0), flow.run():
        acme = make_request(customer, issue)
    with freeze_time(T0 + 10 * M), flow.run():
        globex = make_request(other_customer, hidden, name="Secret thing")
    return {"issue": issue, "hidden": hidden, "acme": acme, "globex": globex}


@pytest.mark.contract
class TestTimers:
    def test_work_item_timers_for_admin_and_member(self, workspace, project, admin, member, two_timers):
        issue = two_timers["issue"]
        url = f"/api/v1/workspaces/{workspace.slug}/projects/{project.id}/work-items/{issue.id}/sla/"
        with freeze_time(T0 + 30 * M):
            as_admin = admin[1].get(url)
            as_member = member[1].get(url)
            as_session = session_for(member[0]).get(url.replace("/api/v1/", "/api/"))
        assert as_admin.status_code == 200 and len(as_admin.data) == 1
        timer = as_admin.data[0]
        assert timer["customer"]["name"] == "ACME" and timer["customer_request"]["name"] == "Login broken"
        assert timer["status"] == "running"
        assert timer["first_response"]["remaining_seconds"] == 30 * 60
        assert timer["first_response"]["due_at"] == (T0 + H).isoformat()
        assert timer["work_item"]["key"] == f"APP-{issue.sequence_id}"
        assert as_member.status_code == 200 and as_member.data[0]["customer"] is None
        assert as_member.data[0]["customer_request"] is None and as_member.data[0]["policy"]["name"] == "Standard"
        assert as_session.status_code == 200 and as_session.data == as_member.data

    def test_work_item_timers_refused(self, workspace, project, guest, make_user, two_timers, other_workspace, admin):
        issue = two_timers["issue"]
        url = f"/api/v1/workspaces/{workspace.slug}/projects/{project.id}/work-items/{issue.id}/sla/"
        assert guest[1].get(url).status_code == 403
        # A workspace member outside the project.
        _user, outside = make_user(MEMBER, workspace=workspace)
        assert outside.get(url).status_code == 404
        # The private project's item through the other project's URL.
        hidden = two_timers["hidden"]
        assert (
            admin[1]
            .get(f"/api/v1/workspaces/{workspace.slug}/projects/{project.id}/work-items/{hidden.id}/sla/")
            .status_code
            == 404
        )
        theirs = other_workspace["issue"]
        assert (
            admin[1]
            .get(
                f"/api/v1/workspaces/{workspace.slug}/projects/{other_workspace['project'].id}/work-items/{theirs.id}/sla/"
            )
            .status_code
            == 404
        )

    def test_badges(self, workspace, project, member, states, two_timers):
        issue = two_timers["issue"]
        plain = make_issue(project, name="No customer", state=states["todo"])
        url = (
            f"/api/v1/workspaces/{workspace.slug}/projects/{project.id}/sla-badges/?work_item_ids={issue.id},{plain.id}"
        )
        with freeze_time(T0 + 50 * M):
            response = member[1].get(url)
        assert response.status_code == 200
        assert set(response.data) == {str(issue.id)}
        badge = response.data[str(issue.id)]
        assert badge["status"] == "warning" and badge["metric"] == "first_response"
        assert badge["remaining_seconds"] == 10 * 60
        assert member[1].get(url.split("?")[0] + "?work_item_ids=nope").status_code == 400

    def test_timer_list_and_detail_admin_only(self, workspace, admin, member, two_timers, project):
        with freeze_time(T0 + 30 * M):
            response = admin[1].get(sla_url(workspace, "timers/"))
        assert response.status_code == 200
        names = [item["customer_request"]["name"] for item in response.data["results"]]
        assert names == ["Secret thing", "Login broken"]
        assert (
            admin[1]
            .get(sla_url(workspace, f"timers/?customer_id={two_timers['acme'].customer_id}"))
            .data["results"][0]["customer_request"]["name"]
            == "Login broken"
        )
        assert len(admin[1].get(sla_url(workspace, f"timers/?project_id={project.id}")).data["results"]) == 1
        assert admin[1].get(sla_url(workspace, "timers/?status=bogus")).status_code == 400
        assert admin[1].get(sla_url(workspace, "timers/?customer_id=nope")).status_code == 400
        assert member[1].get(sla_url(workspace, "timers/")).status_code == 403
        timer = SLATimer.objects.get(customer_request=two_timers["acme"])
        detail = admin[1].get(sla_url(workspace, f"timers/{timer.id}/"))
        assert detail.status_code == 200 and detail.data["events"] == []
        assert member[1].get(sla_url(workspace, f"timers/{timer.id}/")).status_code == 403

    def test_status_filters(self, workspace, admin, two_timers, states, flow):
        issue = two_timers["issue"]
        with freeze_time(T0 + 20 * M), flow.run():
            update_issue(admin[1], issue, {"state": str(states["waiting on customer"].id)})
        with freeze_time(T0 + 75 * M):

            def names(status):
                data = admin[1].get(sla_url(workspace, f"timers/?status={status}")).data["results"]
                return sorted(item["customer_request"]["name"] for item in data)

            assert names("open") == ["Login broken", "Secret thing"]
            assert names("paused") == ["Login broken"]
            assert names("breached") == ["Secret thing"]
            assert names("running") == [] and names("closed") == [] and names("met") == []


@pytest.mark.contract
class TestReport:
    def test_report_and_breach_rate(self, workspace, admin, member, two_timers, states, flow):
        issue = two_timers["issue"]
        # ACME: answered and resolved in time; Globex: never answered, breached.
        with freeze_time(T0 + 30 * M), flow.run():
            update_issue(admin[1], issue, {"state": str(states["done"].id)})
        with freeze_time(T0 + 2 * H):
            from plane.sla import services

            services.check_due()
            response = admin[1].get(sla_url(workspace, "report/?from=2026-01-01&to=2026-01-31"))
        assert response.status_code == 200, response.data
        data = response.data
        assert data["open_by_status"] == {"running": 0, "warning": 0, "paused": 0, "breached": 1}
        assert data["totals"]["total"] == 2 and data["totals"]["met"] == 1 and data["totals"]["breached"] == 1
        assert data["totals"]["breach_rate"] == 0.5
        by_customer = {row["customer_name"]: row for row in data["by_customer"]}
        assert by_customer["ACME"]["breach_rate"] == 0.0 and by_customer["Globex"]["breach_rate"] == 1.0
        assert data["by_month"] == [{**data["by_month"][0], "month": "2026-01"}]
        assert data["by_policy"][0]["policy_name"] == "Standard"
        assert member[1].get(sla_url(workspace, "report/")).status_code == 403
        assert admin[1].get(sla_url(workspace, "report/?from=2026-02-01&to=2026-01-01")).status_code == 400
        assert admin[1].get(sla_url(workspace, "report/?from=yesterday")).status_code == 400

    def test_csv_export(self, workspace, admin, member, two_timers, customer):
        customer.name = "=HYPERLINK(evil)"
        customer.save()
        with freeze_time(T0 + 30 * M):
            response = admin[1].get(sla_url(workspace, "report/export/?from=2026-01-01&to=2026-01-31"))
            assert response.status_code == 200
            assert response["Content-Type"].startswith("text/csv")
            body = b"".join(response.streaming_content).decode()
        rows = list(csv.reader(io.StringIO(body)))
        assert rows[0][:3] == ["timer_id", "customer", "customer_request"]
        assert len(rows) == 3
        assert rows[1][1] == "'=HYPERLINK(evil)" and rows[1][2] == "Login broken"
        assert rows[1][9] == "running" and rows[1][10] == "60" and rows[1][11] == "30"
        assert member[1].get(sla_url(workspace, "report/export/")).status_code == 403
