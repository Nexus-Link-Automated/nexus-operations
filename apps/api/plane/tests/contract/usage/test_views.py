# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""The usage endpoints: who sees what (members their own, admins the workspace), the caps editor, a job's usage,
and how summaries add up across months and time zones."""

import pytest

from plane.coding import bot_members
from plane.coding.services import start_job
from plane.db.models import ProjectMember, User, Workspace, WorkspaceMember
from plane.db.models.api import AGENT_SESSION_TOKEN_LABEL, APIToken
from plane.usage.models import UsageCap, UsageKind

from .conftest import ADMIN, MEMBER, client_for, fresh_slug, session_for, utc


@pytest.fixture
def outsider(db):
    """An admin of another workspace, not a member of this one."""
    user = User.objects.create(email="outsider@example.com", username="outsider")
    other = Workspace.objects.create(name="Elsewhere", slug=fresh_slug(), owner=user)
    WorkspaceMember.objects.create(workspace=other, member=user, role=ADMIN)
    return user, client_for(user), other


@pytest.fixture
def people(admin, member, other_member, guest):
    return {"admin": admin, "member": member, "other": other_member, "guest": guest}


@pytest.mark.contract
@pytest.mark.django_db
class TestPermissions:
    @pytest.mark.parametrize(
        ("who", "expected"),
        [("admin", 200), ("member", 403), ("guest", 403), ("outsider", 403)],
    )
    @pytest.mark.parametrize("path", ["summary/", "caps/"])
    def test_the_workspace_view_and_caps_are_for_admins(self, people, outsider, usage_url, who, expected, path):
        client = outsider[1] if who == "outsider" else people[who][1]
        assert client.get(usage_url(path)).status_code == expected

    @pytest.mark.parametrize(("who", "expected"), [("admin", 200), ("member", 200), ("guest", 200), ("outsider", 403)])
    def test_everyone_in_the_workspace_sees_their_own(self, people, outsider, usage_url, who, expected):
        client = outsider[1] if who == "outsider" else people[who][1]
        assert client.get(usage_url("me/")).status_code == expected

    def test_both_mounts_answer_the_same(self, admin, member, usage_url, make_record):
        user, _ = member
        make_record(user, input_tokens=10)
        for base in ("/api/v1", "/api"):
            client = admin[1] if base == "/api/v1" else session_for(admin[0])
            assert client.get(usage_url("summary/", base=base)).data["totals"]["tokens"] == 10
            member_client = member[1] if base == "/api/v1" else session_for(user)
            assert member_client.get(usage_url("summary/", base=base)).status_code == 403
            assert member_client.get(usage_url("me/", base=base)).data["totals"]["tokens"] == 10

    def test_records_are_everyones_for_admins_and_your_own_otherwise(
        self, admin, member, other_member, usage_url, make_record
    ):
        mine = make_record(member[0], input_tokens=1)
        theirs = make_record(other_member[0], input_tokens=2)
        all_ids = {row["id"] for row in admin[1].get(usage_url("records/")).data["results"]}
        assert all_ids == {str(mine.id), str(theirs.id)}
        own = member[1].get(usage_url("records/")).data["results"]
        assert [row["id"] for row in own] == [str(mine.id)]
        # Asking for someone else's gives nothing, not theirs.
        asked = member[1].get(usage_url("records/"), {"member": str(other_member[0].id)}).data["results"]
        assert asked == []
        row = own[0]
        assert row["member_name"] == "Mia Member" and row["member_is_bot"] is False
        assert row["cost_usd"] is None and row["tokens"] == 1

    def test_a_bot_member_sees_its_own_usage_only(self, workspace, member, usage_url, make_record):
        bot, _ = bot_members.create_bot(workspace, "Builder", MEMBER)
        make_record(bot.user, input_tokens=7)
        make_record(member[0], input_tokens=100)
        client = client_for(bot.user)
        assert client.get(usage_url("me/")).data["totals"]["tokens"] == 7
        assert client.get(usage_url("summary/")).status_code == 403
        assert len(client.get(usage_url("records/")).data["results"]) == 1

    def test_nothing_crosses_workspaces(self, admin, outsider, usage_url, make_record):
        user, client, other = outsider
        make_record(user, input_tokens=50, in_workspace=other)
        assert admin[1].get(usage_url("summary/")).data["totals"]["tokens"] == 0
        assert client.get(usage_url("summary/", slug=other.slug)).data["totals"]["tokens"] == 50
        assert client.get(usage_url("records/")).status_code == 403
        assert client.get(usage_url("summary/", slug="no-such-workspace")).status_code in (403, 404)


@pytest.mark.contract
@pytest.mark.django_db
class TestCapsEditor:
    def test_an_admin_sets_a_default_an_override_and_a_workspace_cap(self, admin, member, usage_url):
        _, client = admin
        user, _ = member
        res = client.post(usage_url("caps/"), {"scope": "member", "max_coding_jobs": 5}, format="json")
        assert res.status_code == 201, res.data
        res = client.post(
            usage_url("caps/"), {"scope": "member", "member": str(user.id), "max_tokens": 1000}, format="json"
        )
        assert res.status_code == 201 and res.data["member_name"] == "Mia Member"
        res = client.post(usage_url("caps/"), {"scope": "workspace", "max_cost_usd": "250.50"}, format="json")
        assert res.status_code == 201 and res.data["max_cost_usd"] == 250.5
        listed = client.get(usage_url("caps/")).data
        assert len(listed) == 3

    def test_setting_the_same_cap_again_replaces_it(self, admin, usage_url):
        _, client = admin
        first = client.post(usage_url("caps/"), {"scope": "member", "max_coding_jobs": 5}, format="json")
        second = client.post(usage_url("caps/"), {"scope": "member", "max_tokens": 10}, format="json")
        assert second.status_code == 200
        assert second.data["id"] == first.data["id"]
        assert (second.data["max_coding_jobs"], second.data["max_tokens"]) == (None, 10)
        assert UsageCap.objects.count() == 1

    def test_a_cap_is_changed_and_removed(self, admin, usage_url, make_cap):
        _, client = admin
        cap = make_cap(max_tokens=10)
        res = client.patch(usage_url(f"caps/{cap.id}/"), {"max_tokens": 20, "max_coding_jobs": 1}, format="json")
        assert res.status_code == 200 and res.data["max_tokens"] == 20
        assert client.patch(usage_url(f"caps/{cap.id}/"), {"scope": "workspace"}, format="json").status_code == 400
        assert client.delete(usage_url(f"caps/{cap.id}/")).status_code == 204
        assert not UsageCap.all_objects.filter(pk=cap.pk).exists()

    @pytest.mark.parametrize(
        "body",
        [
            {"scope": "member"},
            {"scope": "team", "max_tokens": 1},
            {"scope": "workspace", "member": "MEMBER", "max_tokens": 1},
            {"scope": "member", "max_tokens": -1},
            {"scope": "member", "max_cost_usd": "abc"},
            {"scope": "member", "member": "00000000-0000-0000-0000-000000000000", "max_tokens": 1},
            {"scope": "member", "member": "OUTSIDER", "max_tokens": 1},
        ],
    )
    def test_invalid_caps_are_refused(self, admin, member, outsider, usage_url, body):
        body = dict(body)
        if body.get("member") == "MEMBER":
            body["member"] = str(member[0].id)
        if body.get("member") == "OUTSIDER":
            body["member"] = str(outsider[0].id)
        res = admin[1].post(usage_url("caps/"), body, format="json")
        assert res.status_code == 400, res.data
        assert not UsageCap.objects.exists()

    def test_only_admins_change_caps(self, admin, member, guest, usage_url, make_cap):
        cap = make_cap(max_tokens=10)
        for client in (member[1], guest[1]):
            assert (
                client.post(usage_url("caps/"), {"scope": "member", "max_tokens": 1}, format="json").status_code == 403
            )
            assert client.patch(usage_url(f"caps/{cap.id}/"), {"max_tokens": 99}, format="json").status_code == 403
            assert client.delete(usage_url(f"caps/{cap.id}/")).status_code == 403
        cap.refresh_from_db()
        assert cap.max_tokens == 10

    def test_an_admins_agent_session_cannot_change_caps(self, admin, usage_url, make_cap):
        user, _ = admin
        token = APIToken.objects.create(user=user, label=AGENT_SESSION_TOKEN_LABEL, token="plane_api_agentsession1")
        from rest_framework.test import APIClient

        client = APIClient()
        client.credentials(HTTP_X_API_KEY=token.token)
        res = client.post(usage_url("caps/"), {"scope": "member", "max_tokens": 1}, format="json")
        assert res.status_code == 403 and res.data["code"] == "AGENT_SESSION_NOT_ALLOWED"
        cap = make_cap(max_tokens=10)
        assert client.delete(usage_url(f"caps/{cap.id}/")).status_code == 403

    def test_a_cap_of_another_workspace_is_not_found(self, admin, outsider, usage_url):
        cap = UsageCap.objects.create(workspace=outsider[2], scope="member", max_tokens=1)
        assert admin[1].get(usage_url(f"caps/{cap.id}/")).status_code == 404
        assert admin[1].delete(usage_url(f"caps/{cap.id}/")).status_code == 404

    def test_my_usage_lists_the_caps_that_apply_to_me(self, member, usage_url, make_cap, make_record):
        user, client = member
        make_cap(max_tokens=100)
        make_cap(scope="workspace", max_coding_jobs=10)
        make_record(user, input_tokens=60)
        caps = {(cap["scope"], cap["measure"]): cap for cap in client.get(usage_url("me/")).data["caps"]}
        assert caps[("member", "tokens")]["used"] == 60 and caps[("member", "tokens")]["reached"] is False
        assert caps[("workspace", "coding_jobs")]["used"] == 1


@pytest.mark.contract
@pytest.mark.django_db
class TestJobUsage:
    def url(self, jobs_url, job, base="/api/v1"):
        return jobs_url(job.project_id, job.issue_id, f"{job.id}/usage/", base=base)

    def test_the_starter_and_admins_see_it_others_do_not(
        self, admin, member, other_member, guest, issue, coding_settings, jobs_url
    ):
        job = start_job(issue, "fix_bug", "codex", member[0])
        res = member[1].get(self.url(jobs_url, job))
        assert res.status_code == 200, res.data
        assert res.data["tracked"] is True and res.data["tokens_reported"] is False
        assert admin[1].get(self.url(jobs_url, job)).status_code == 200
        assert session_for(member[0]).get(self.url(jobs_url, job, base="/api")).status_code == 200
        assert other_member[1].get(self.url(jobs_url, job)).status_code == 403
        # A guest who cannot see the work item: not found, as for the work item.
        assert guest[1].get(self.url(jobs_url, job)).status_code in (403, 404)

    def test_a_job_from_before_usage_tracking_says_so(self, admin, start, jobs_url):
        job = start(admin[0])
        res = admin[1].get(self.url(jobs_url, job))
        assert res.status_code == 200 and res.data == {"job": str(job.id), "tracked": False}

    def test_a_job_of_another_workspace_is_not_reachable(self, admin, other_workspace, jobs_url, workspace):
        job = other_workspace["job"]
        item = f"/api/v1/workspaces/{workspace.slug}/projects/{job.project_id}/work-items/{job.issue_id}"
        url = f"{item}/coding-jobs/{job.id}/usage/"
        assert admin[1].get(url).status_code == 404

    def test_a_non_member_of_the_project_is_refused(
        self, make_user, workspace, issue, member, coding_settings, jobs_url
    ):
        job = start_job(issue, "fix_bug", "codex", member[0])
        _, client = make_user(ADMIN, workspace=workspace)
        assert client.get(self.url(jobs_url, job)).status_code == 403


@pytest.mark.contract
@pytest.mark.django_db
class TestSummaries:
    def test_totals_and_groups_add_up(self, admin, member, other_member, project, usage_url, make_record):
        user, other = member[0], other_member[0]
        make_record(user, input_tokens=100, output_tokens=10, cost="0.50", project=project, model="gpt-test")
        make_record(user, input_tokens=50, output_tokens=5, reported=True, project=project, model="gpt-test")
        make_record(other, kind=UsageKind.AGENT_TURN, input_tokens=0, reported=False, agent="claude", agent_name="Maia")
        data = admin[1].get(usage_url("summary/"), {"group_by": "member"}).data
        totals = data["totals"]
        assert (totals["runs"], totals["coding_jobs"], totals["agent_turns"]) == (3, 2, 1)
        assert (totals["tokens"], totals["cost_usd"]) == (165, 0.5)
        assert (totals["untracked_runs"], totals["unpriced_runs"]) == (1, 1)
        by_member = {row["key"]: row for row in data["results"]}
        assert by_member[str(user.id)]["tokens"] == 165 and by_member[str(user.id)]["label"] == "Mia Member"
        assert by_member[str(other.id)]["runs"] == 1
        agents = {
            row["label"]: row["runs"]
            for row in admin[1].get(usage_url("summary/"), {"group_by": "agent"}).data["results"]
        }
        assert agents == {"Codex": 2, "Maia": 1}
        projects = admin[1].get(usage_url("summary/"), {"group_by": "project"}).data["results"]
        assert {row["label"] for row in projects} == {"APP App", "No project"}
        models = admin[1].get(usage_url("summary/"), {"group_by": "model"}).data["results"]
        assert {row["key"] for row in models} == {"gpt-test", None}

    def test_months_follow_the_workspace_time_zone(self, admin, member, workspace, usage_url, make_record):
        user = member[0]
        workspace.timezone = "Asia/Tokyo"
        workspace.save(update_fields=["timezone"])
        make_record(user, input_tokens=1, started_at=utc(2026, 10, 31, 14, 59))  # 31 Oct 23:59 in Tokyo
        make_record(user, input_tokens=2, started_at=utc(2026, 10, 31, 15, 0))  # 1 Nov 00:00 in Tokyo
        make_record(user, input_tokens=4, started_at=utc(2026, 9, 30, 14, 59))  # 30 Sep 23:59: before the range
        data = admin[1].get(usage_url("summary/"), {"group_by": "month", "from": "2026-10", "to": "2026-11"}).data
        assert data["timezone"] == "Asia/Tokyo" and (data["from"], data["to"]) == ("2026-10", "2026-11")
        assert [(row["key"], row["tokens"]) for row in data["results"]] == [("2026-10", 1), ("2026-11", 2)]
        assert data["totals"]["tokens"] == 3

    def test_the_same_records_split_differently_in_another_time_zone(
        self, admin, member, workspace, usage_url, make_record
    ):
        user = member[0]
        workspace.timezone = "America/Los_Angeles"
        workspace.save(update_fields=["timezone"])
        make_record(user, input_tokens=1, started_at=utc(2026, 11, 1, 6, 59))  # 31 Oct 23:59 PDT
        make_record(user, input_tokens=2, started_at=utc(2026, 11, 1, 7, 0))  # 1 Nov 00:00 PDT
        data = admin[1].get(usage_url("summary/"), {"group_by": "month", "from": "2026-10", "to": "2026-11"}).data
        assert [(row["key"], row["tokens"]) for row in data["results"]] == [("2026-10", 1), ("2026-11", 2)]

    def test_a_range_across_the_new_year(self, admin, member, usage_url, make_record):
        user = member[0]
        make_record(user, input_tokens=1, started_at=utc(2026, 12, 31, 23, 59))
        make_record(user, input_tokens=2, started_at=utc(2027, 1, 1, 0, 0))
        data = admin[1].get(usage_url("summary/"), {"group_by": "month", "from": "2026-12", "to": "2027-01"}).data
        assert [(row["key"], row["tokens"]) for row in data["results"]] == [("2026-12", 1), ("2027-01", 2)]
        only_january = admin[1].get(usage_url("summary/"), {"from": "2027-01"}).data
        assert only_january["totals"]["tokens"] == 2

    def test_filters(self, admin, member, other_member, project, usage_url, make_record):
        make_record(member[0], input_tokens=1, project=project)
        make_record(other_member[0], kind=UsageKind.AGENT_TURN, input_tokens=2, agent="claude")
        get = lambda **params: admin[1].get(usage_url("summary/"), params).data["totals"]["tokens"]  # noqa: E731
        assert get(kind="agent_turn") == 2
        assert get(member=str(member[0].id)) == 1
        assert get(project=str(project.id)) == 1
        assert get(agent="CLAUDE") == 2

    @pytest.mark.parametrize(
        "params",
        [
            {"group_by": "week"},
            {"from": "2026-13"},
            {"from": "October"},
            {"from": "2026-11", "to": "2026-10"},
            {"from": "2020-01", "to": "2026-01"},
            {"kind": "job"},
            {"source": "elsewhere"},
            {"member": "not-a-uuid"},
            {"project": "1"},
        ],
    )
    def test_bad_parameters_are_400(self, admin, usage_url, params):
        res = admin[1].get(usage_url("summary/"), params)
        assert res.status_code == 400, res.data

    def test_my_usage_cannot_group_by_member(self, member, usage_url):
        assert member[1].get(usage_url("me/"), {"group_by": "member"}).status_code == 400

    def test_my_usage_by_month_defaults_to_six_months(self, member, usage_url):
        data = member[1].get(usage_url("me/")).data
        assert data["group_by"] == "month"
        first, last = data["from"], data["to"]
        months = (int(last[:4]) - int(first[:4])) * 12 + int(last[5:]) - int(first[5:]) + 1
        assert months == 6

    def test_a_removed_member_still_counts_in_the_workspace_total(self, admin, member, usage_url, make_record):
        user = member[0]
        make_record(user, input_tokens=9)
        ProjectMember.objects.filter(member=user).delete()
        WorkspaceMember.objects.filter(member=user).update(is_active=False)
        assert admin[1].get(usage_url("summary/")).data["totals"]["tokens"] == 9
