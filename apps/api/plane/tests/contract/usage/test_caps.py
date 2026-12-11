# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Monthly caps: what a start over one gets, where the boundary is, whose caps apply (people, bots, the workspace),
which month counts, and two starts racing at the cap."""

import threading
import time
from unittest import mock
from zoneinfo import ZoneInfo

import pytest
from django.db import connection

from plane.coding import bot_members
from plane.coding.models import CodingJob, JobOutcome, JobStatus
from plane.coding.services import retry_job, start_job
from plane.usage import services
from plane.usage.exceptions import UsageCapReached
from plane.usage.models import UsageKind, UsageRecord

from .conftest import MEMBER, client_for, utc
from plane.tests.contract.coding.conftest import make_issue


def start_url(jobs_url, project, issue, base="/api/v1"):
    return jobs_url(project.id, issue.id, base=base)


@pytest.mark.contract
@pytest.mark.django_db
class TestCodingJobStarts:
    def test_without_caps_jobs_start_and_each_gets_a_usage_record(
        self, admin, project, issue, coding_settings, jobs_url
    ):
        user, client = admin
        res = client.post(start_url(jobs_url, project, issue), {"action": "fix_bug", "agent": "codex"}, format="json")
        assert res.status_code == 201, res.data
        record = UsageRecord.objects.get(coding_job_id=res.data["id"])
        assert (record.kind, record.source, record.member, record.agent, record.agent_name) == (
            UsageKind.CODING_JOB,
            "coding_job",
            user,
            "codex",
            "Codex",
        )
        assert record.project_id == project.id
        assert record.tokens_reported is False

    def test_the_job_cap_refuses_the_start_at_the_limit_not_before(
        self, member, project, coding_settings, jobs_url, make_cap
    ):
        user, client = member
        make_cap(max_coding_jobs=2)
        for name in ("one", "two"):
            item = make_issue(project, name)
            res = client.post(
                start_url(jobs_url, project, item), {"action": "fix_bug", "agent": "codex"}, format="json"
            )
            assert res.status_code == 201, res.data
        third = make_issue(project, "three")
        res = client.post(start_url(jobs_url, project, third), {"action": "fix_bug", "agent": "codex"}, format="json")
        assert res.status_code == 403
        assert res.data["code"] == "USAGE_CAP_REACHED"
        assert res.data["error"].startswith("Your monthly usage cap is reached: 2 of 2 coding jobs this month.")
        assert res.data["cap"]["scope"] == "member"
        assert res.data["cap"]["measure"] == "coding_jobs"
        assert (res.data["cap"]["limit"], res.data["cap"]["used"]) == (2, 2)
        assert res.data["cap"]["resets_at"]
        # Refused before anything was made.
        assert not CodingJob.objects.filter(issue=third).exists()
        assert UsageRecord.objects.filter(member=user).count() == 2

    def test_a_token_cap_allows_one_token_below_it_and_refuses_at_it(
        self, member, issue, coding_settings, make_cap, make_record
    ):
        user, _ = member
        make_cap(max_tokens=1000)
        make_record(user, input_tokens=900, output_tokens=99)
        job = start_job(issue, "fix_bug", "codex", user)
        assert job.pk
        make_record(user, output_tokens=1)
        other = make_issue(issue.project, "next")
        with pytest.raises(UsageCapReached) as refused:
            start_job(other, "fix_bug", "codex", user)
        assert refused.value.cap["measure"] == "tokens"
        assert (refused.value.cap["limit"], refused.value.cap["used"]) == (1000, 1000)

    def test_a_cost_cap_counts_only_priced_usage(self, member, issue, coding_settings, make_cap, make_record):
        user, _ = member
        make_cap(max_cost_usd="1.00")
        make_record(user, input_tokens=5_000_000, reported=True, cost=None)  # no price: no cost
        make_record(user, cost="0.99")
        start_job(issue, "fix_bug", "codex", user)
        make_record(user, cost="0.01")
        with pytest.raises(UsageCapReached) as refused:
            start_job(make_issue(issue.project, "next"), "fix_bug", "codex", user)
        assert refused.value.cap["measure"] == "cost_usd"
        assert refused.value.cap["used"] == 1.0
        assert "$1.00 of $1.00" in refused.value.message

    def test_a_members_own_cap_replaces_the_default(
        self, member, other_member, project, coding_settings, make_cap, make_record
    ):
        user, _ = member
        other, _ = other_member
        make_cap(max_coding_jobs=1)
        make_cap(member=user, max_coding_jobs=3)
        for index in range(3):
            start_job(make_issue(project, f"mine {index}"), "fix_bug", "codex", user)
        with pytest.raises(UsageCapReached):
            start_job(make_issue(project, "mine 4"), "fix_bug", "codex", user)
        start_job(make_issue(project, "theirs 1"), "fix_bug", "codex", other)
        with pytest.raises(UsageCapReached):
            start_job(make_issue(project, "theirs 2"), "fix_bug", "codex", other)

    def test_an_override_without_a_limit_on_a_measure_lifts_the_default_on_it(
        self, member, project, coding_settings, make_cap
    ):
        user, _ = member
        make_cap(max_coding_jobs=1)
        make_cap(member=user, max_tokens=10**9)
        start_job(make_issue(project, "a"), "fix_bug", "codex", user)
        start_job(make_issue(project, "b"), "fix_bug", "codex", user)

    def test_the_workspace_cap_counts_everyone(self, member, other_member, project, coding_settings, make_cap):
        user, _ = member
        other, _ = other_member
        make_cap(scope="workspace", max_coding_jobs=2)
        start_job(make_issue(project, "a"), "fix_bug", "codex", user)
        start_job(make_issue(project, "b"), "fix_bug", "codex", other)
        with pytest.raises(UsageCapReached) as refused:
            start_job(make_issue(project, "c"), "fix_bug", "codex", user)
        assert refused.value.cap["scope"] == "workspace"
        assert refused.value.message.startswith("This workspace's monthly usage cap is reached")

    def test_a_retry_over_the_cap_is_refused_too(self, member, issue, coding_settings, make_cap, jobs_url):
        user, client = member
        job = start_job(issue, "fix_bug", "codex", user)
        CodingJob.objects.filter(pk=job.pk).update(status=JobStatus.CANCELLED, outcome=JobOutcome.JOB_ERROR)
        job.refresh_from_db()
        make_cap(max_coding_jobs=1)
        with pytest.raises(UsageCapReached):
            retry_job(job, user)
        res = client.post(jobs_url(issue.project_id, issue.id, f"{job.id}/retry/"), {}, format="json")
        assert res.status_code == 403
        assert res.data["code"] == "USAGE_CAP_REACHED"

    def test_the_web_app_route_refuses_with_the_same_code(
        self, member, project, issue, coding_settings, make_cap, jobs_url
    ):
        from .conftest import session_for

        user, _ = member
        make_cap(max_coding_jobs=0)
        res = session_for(user).post(
            start_url(jobs_url, project, issue, base="/api"), {"action": "fix_bug", "agent": "codex"}, format="json"
        )
        assert res.status_code == 403
        assert res.data["code"] == "USAGE_CAP_REACHED"

    def test_a_bot_member_counts_against_its_own_cap(
        self, workspace, member, project, coding_settings, make_cap, jobs_url
    ):
        from plane.db.models import ProjectMember

        user, _ = member
        bot, token = bot_members.create_bot(workspace, "Builder", MEMBER)
        ProjectMember.objects.create(project=project, member=bot.user, role=MEMBER, is_active=True)
        make_cap(max_coding_jobs=1)
        bot_client = client_for(bot.user)
        res = bot_client.post(
            start_url(jobs_url, project, make_issue(project, "b1")),
            {"action": "fix_bug", "agent": "codex"},
            format="json",
        )
        assert res.status_code == 201, res.data
        assert UsageRecord.objects.get(coding_job_id=res.data["id"]).member == bot.user
        res = bot_client.post(
            start_url(jobs_url, project, make_issue(project, "b2")),
            {"action": "fix_bug", "agent": "codex"},
            format="json",
        )
        assert res.status_code == 403
        assert res.data["code"] == "USAGE_CAP_REACHED"
        # The bot's jobs are not the person's: they still have theirs.
        start_job(make_issue(project, "p1"), "fix_bug", "codex", user)

    def test_job_caps_do_not_apply_to_agent_turns_but_token_caps_do(self, workspace, member, make_cap, make_record):
        user, _ = member
        make_cap(max_coding_jobs=0)
        services.check_caps(workspace, user, UsageKind.AGENT_TURN)
        with pytest.raises(UsageCapReached):
            services.check_caps(workspace, user, UsageKind.CODING_JOB)
        make_cap(scope="workspace", max_tokens=10)
        make_record(user, kind=UsageKind.AGENT_TURN, input_tokens=10)
        with pytest.raises(UsageCapReached):
            services.check_caps(workspace, user, UsageKind.AGENT_TURN)

    def test_cap_refusal_answers_instead_of_raising(self, workspace, member, make_cap):
        user, _ = member
        assert services.cap_refusal(workspace, user) is None
        make_cap(max_tokens=0)
        refusal = services.cap_refusal(workspace, user, UsageKind.AGENT_TURN)
        assert refusal is not None and refusal.body()["code"] == "USAGE_CAP_REACHED"

    def test_caps_of_another_workspace_do_not_apply(self, other_workspace, member, issue, coding_settings):
        from plane.usage.models import UsageCap

        user, _ = member
        UsageCap.objects.create(workspace=other_workspace["workspace"], scope="member", max_coding_jobs=0)
        UsageCap.objects.create(workspace=other_workspace["workspace"], scope="workspace", max_coding_jobs=0)
        assert start_job(issue, "fix_bug", "codex", user).pk


@pytest.mark.contract
@pytest.mark.django_db
class TestMonths:
    def test_last_months_usage_does_not_count_and_the_month_is_the_workspaces(
        self, workspace, member, make_cap, make_record
    ):
        user, _ = member
        workspace.timezone = "Asia/Tokyo"
        workspace.save(update_fields=["timezone"])
        make_cap(max_tokens=100)
        # 31 October 23:30 in Tokyo: October there, though it is the same day in UTC.
        make_record(user, input_tokens=100, started_at=utc(2026, 10, 31, 14, 30))
        services.check_caps(workspace, user, UsageKind.AGENT_TURN, now=utc(2026, 10, 31, 15, 30))  # 1 Nov, 00:30
        with pytest.raises(UsageCapReached) as refused:
            services.check_caps(workspace, user, UsageKind.AGENT_TURN, now=utc(2026, 10, 31, 14, 59))
        assert refused.value.cap["resets_at"] == "2026-11-01T00:00:00+09:00"
        assert refused.value.cap["timezone"] == "Asia/Tokyo"
        assert "1 November 2026 (Asia/Tokyo)" in refused.value.message

    def test_a_month_starts_at_local_midnight_across_daylight_saving(self):
        zone = ZoneInfo("America/New_York")
        # 1 November 2026, 00:00 EDT is 04:00 UTC; 1 December, 00:00 EST is 05:00 UTC.
        start = services.month_start(zone, utc(2026, 11, 15, 12))
        assert start.astimezone(ZoneInfo("UTC")) == utc(2026, 11, 1, 4)
        assert services.next_month(start).astimezone(ZoneInfo("UTC")) == utc(2026, 12, 1, 5)
        assert services.month_start(zone, utc(2026, 11, 1, 3, 59)).month == 10
        assert services.add_months(start, -11).astimezone(ZoneInfo("UTC")) == utc(2025, 12, 1, 5)
        assert services.add_months(start, 2).year == 2027

    def test_an_unknown_time_zone_falls_back_to_utc(self, workspace):
        workspace.timezone = "Mars/Olympus_Mons"
        assert str(services.workspace_zone(workspace)) == "UTC"


@pytest.mark.contract
@pytest.mark.django_db(transaction=True)
class TestRace:
    def test_two_starts_racing_at_the_job_cap_cannot_both_pass(self, member, project, coding_settings, make_cap):
        user, _ = member
        make_cap(max_coding_jobs=1)
        items = [make_issue(project, "first"), make_issue(project, "second")]
        barrier = threading.Barrier(2)
        outcomes = []
        real_record = services.start_job_record

        def slow_record(job, requester):
            record = real_record(job, requester)
            # Hold the start's transaction open, so the other start checks the cap meanwhile.
            time.sleep(0.5)
            return record

        def run(item):
            try:
                barrier.wait()
                start_job(item, "fix_bug", "codex", user)
                outcomes.append("started")
            except UsageCapReached:
                outcomes.append("refused")
            finally:
                connection.close()

        with mock.patch("plane.coding.services.start_job_record", side_effect=slow_record):
            threads = [threading.Thread(target=run, args=(item,)) for item in items]
            for thread in threads:
                thread.start()
            for thread in threads:
                thread.join(timeout=30)
        assert sorted(outcomes) == ["refused", "started"]
        assert CodingJob.objects.filter(issue__in=items).count() == 1
        assert UsageRecord.objects.filter(member=user).count() == 1
