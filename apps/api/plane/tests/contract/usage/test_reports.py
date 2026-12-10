# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""How usage arrives and is priced: the machine's job result (and older machines that send none), the bridge's report
of an agents-page turn, the instance's price table and the task that prices records once a model has a price."""

import uuid
from datetime import timedelta
from decimal import Decimal

from unittest import mock

import pytest
from django.core.cache import cache
from django.utils import timezone
from rest_framework.test import APIClient

from plane.coding.models import CodingJob, JobStatus
from plane.coding.services import cancel_job, start_job
from plane.license.models import AgentDefinition, Instance, InstanceAdmin
from plane.tests.contract.coding.test_dispatch import machine_client, run_on
from plane.usage import services
from plane.usage.models import UsagePrice, UsageRecord
from plane.usage.tasks import price_unpriced_usage

from .conftest import session_for

BRIDGE_SECRET = "usage-bridge-secret"
USAGE = {
    "model": "GPT-Test",
    "input_tokens": 2_000_000,
    "output_tokens": 500_000,
    "cached_read_tokens": 1_000_000,
    "cached_write_tokens": 0,
    "duration_ms": 93_000,
    "turns": 2,
}


@pytest.fixture(autouse=True)
def _reset_machine_throttles():
    cache.delete_pattern("coding_machine_*")
    yield
    cache.delete_pattern("coding_machine_*")


def send_result(key, job_id, result, usage=None, **extra):
    body = {"result": result, **extra}
    if usage is not None:
        body["usage"] = usage
    return machine_client(key).post(f"/api/v1/coding-machines/jobs/{job_id}/result/", body, format="json")


@pytest.fixture
def running(member, issue, coding_settings, make_machine):
    """A job of `member`, taken by their machine; returns (job, key)."""
    user, _ = member
    machine, key = make_machine(user)
    job = start_job(issue, "fix_bug", "codex", user)
    run_on(key, job)
    job.refresh_from_db()
    return job, key


COULD_NOT = {"outcome": "could_not_fix", "attempted": "Read the code.", "reason": "Needs a design decision."}


@pytest.mark.contract
@pytest.mark.django_db
class TestMachineReports:
    def test_the_result_carries_the_jobs_usage_and_it_is_priced(self, running, make_price):
        job, key = running
        make_price("gpt-test", input_per_million="2", output_per_million="8", cached_input_per_million="0.5")
        res = send_result(key, job.id, COULD_NOT, USAGE)
        assert res.status_code == 200, res.data
        record = UsageRecord.objects.get(coding_job=job)
        assert record.model == "gpt-test"
        assert record.tokens_reported is True
        assert (record.input_tokens, record.output_tokens, record.cached_read_tokens) == (2_000_000, 500_000, 1_000_000)
        assert (record.duration_ms, record.turns) == (93_000, 2)
        # 1M uncached input at $2, 1M cached at $0.50, 0.5M output at $8.
        assert record.cost_usd == Decimal("6.500000")
        assert record.finished_at is not None

    def test_the_biggest_report_at_the_biggest_price_still_applies_the_result(self, running, make_price):
        # 10^12 tokens at $999,999.999999 per million is ~$10^12, beyond the cost column: clamped, not a 500 that
        # would lose the job's result.
        job, key = running
        top = "999999.999999"
        make_price("gpt-test", input_per_million=top, output_per_million=top)
        biggest = {"model": "gpt-test", "input_tokens": 10**12, "output_tokens": 10**12}
        res = send_result(key, job.id, COULD_NOT, biggest)
        assert res.status_code == 200, res.data
        assert res.data["outcome"] == "could_not_fix"
        assert UsageRecord.objects.get(coding_job=job).cost_usd == services.MAX_COST

    def test_an_older_machine_that_sends_no_usage_still_works(self, running):
        job, key = running
        CodingJob.objects.filter(pk=job.pk).update(started_at=timezone.now() - timedelta(seconds=42))
        res = send_result(key, job.id, COULD_NOT)
        assert res.status_code == 200, res.data
        assert res.data["outcome"] == "could_not_fix"
        record = UsageRecord.objects.get(coding_job=job)
        assert record.tokens_reported is False and record.cost_usd is None
        # The duration from the job's own times, when the machine sent none.
        assert 41_000 <= record.duration_ms <= 60_000

    def test_a_machine_whose_agent_reports_no_tokens_sends_duration_and_turns(self, running):
        job, key = running
        res = send_result(key, job.id, COULD_NOT, {"model": "claude-opus-5-5", "duration_ms": 1234, "turns": 1})
        assert res.status_code == 200
        record = UsageRecord.objects.get(coding_job=job)
        assert (record.tokens_reported, record.model, record.duration_ms) == (False, "claude-opus-5-5", 1234)

    @pytest.mark.parametrize(
        "usage",
        [
            {"input_tokens": -1},
            {"input_tokens": "lots"},
            {"tokens": 5},
            {"duration_ms": 10**13},
            {"model": "x" * 121},
        ],
    )
    def test_a_bad_usage_report_is_refused_and_nothing_changes(self, running, usage):
        job, key = running
        res = send_result(key, job.id, COULD_NOT, usage)
        assert res.status_code == 400
        assert "usage" in res.data["errors"]
        job.refresh_from_db()
        assert job.outcome is None

    def test_usage_still_counts_when_the_job_ended_meanwhile(self, running, member):
        job, key = running
        cancel_job(job, member[0])
        res = send_result(key, job.id, COULD_NOT, USAGE)
        assert res.status_code == 409
        record = UsageRecord.objects.get(coding_job=job)
        assert record.input_tokens == 2_000_000

    def test_another_machine_cannot_report_for_the_job(self, running, other_member, make_machine):
        job, _ = running
        _, other_key = make_machine(other_member[0], name="Other")
        res = send_result(other_key, job.id, COULD_NOT, USAGE)
        assert res.status_code == 404
        assert UsageRecord.objects.get(coding_job=job).tokens_reported is False

    def test_the_job_panel_shows_the_reported_usage(self, running, member, jobs_url):
        job, key = running
        send_result(key, job.id, COULD_NOT, USAGE)
        res = member[1].get(jobs_url(job.project_id, job.issue_id, f"{job.id}/usage/"))
        assert res.data["input_tokens"] == 2_000_000 and res.data["cost_usd"] is None
        assert res.data["work_item"] == str(job.issue_id)

    def test_a_cancelled_job_gets_its_duration_without_a_machine_report(self, member, issue, coding_settings):
        job = start_job(issue, "fix_bug", "codex", member[0])
        cancel_job(job, member[0])
        record = UsageRecord.objects.get(coding_job=job)
        assert record.finished_at is not None and record.duration_ms is not None
        assert CodingJob.objects.get(pk=job.pk).status == JobStatus.CANCELLED

    def test_a_job_started_before_usage_tracking_gets_a_record_when_it_ends(self, running):
        job, key = running
        UsageRecord.all_objects.filter(coding_job=job).delete()
        send_result(key, job.id, COULD_NOT, USAGE)
        record = UsageRecord.objects.get(coding_job=job)
        assert record.member == job.requested_by and record.input_tokens == 2_000_000


@pytest.mark.contract
@pytest.mark.django_db
class TestPricing:
    def test_cost_needs_input_and_output_prices_and_cached_falls_back_to_input(self, make_price):
        price = make_price("m", input_per_million="3", output_per_million=None)
        assert services.estimate_cost(price, 1_000_000, 1_000_000, 0, 0) is None
        price = UsagePrice(model="m2", input_per_million=Decimal("3"), output_per_million=Decimal("15"))
        # Cache reads at the input price when no cached price is set.
        assert services.estimate_cost(price, 1_000_000, 100_000, 400_000, 0) == Decimal("4.500000")
        assert services.estimate_cost(None, 1, 1, 0, 0) is None

    def test_setting_a_price_later_prices_what_had_none_and_keeps_what_had_one(self, member, make_record, make_price):
        user = member[0]
        unpriced = make_record(user, input_tokens=1_000_000, output_tokens=0, model="late-model", cost=None)
        no_tokens = make_record(user, reported=False, model="late-model")
        priced = make_record(user, input_tokens=1_000_000, model="late-model", cost="9.99")
        make_price("late-model", input_per_million="1", output_per_million="1")
        assert price_unpriced_usage("late-model") == 1
        unpriced.refresh_from_db()
        no_tokens.refresh_from_db()
        priced.refresh_from_db()
        assert unpriced.cost_usd == Decimal("1.000000")
        assert no_tokens.cost_usd is None
        assert priced.cost_usd == Decimal("9.990000")

    def test_a_model_without_a_complete_price_prices_nothing(self, member, make_record, make_price):
        make_record(member[0], input_tokens=10, model="half")
        make_price("half", output_per_million=None)
        assert price_unpriced_usage("half") == 0
        assert price_unpriced_usage("never-priced") == 0


@pytest.fixture
def instance(db):
    instance = Instance.objects.first()
    if instance is None:
        instance = Instance.objects.create(
            instance_name="Test",
            instance_id=str(uuid.uuid4()),
            current_version="1.0.0",
            domain="http://localhost",
            last_checked_at=timezone.now(),
            is_setup_done=True,
        )
    return instance


PRICES = "/api/instances/usage-prices/"


@pytest.mark.contract
@pytest.mark.django_db
class TestPriceTable:
    def test_instance_admins_only(self, admin, member, instance):
        # A workspace admin is not an instance admin.
        assert session_for(admin[0]).get(PRICES).status_code == 403
        assert session_for(member[0]).post(PRICES, {"model": "m"}, format="json").status_code == 403
        assert APIClient().get(PRICES).status_code in (401, 403)

    def test_it_starts_empty_and_lists_the_models_agents_reported(self, admin, member, instance, make_record):
        InstanceAdmin.objects.create(instance=instance, user=admin[0], role=20)
        make_record(member[0], input_tokens=5, model="gpt-test")
        make_record(member[0], reported=False, model="gpt-test")
        data = session_for(admin[0]).get(PRICES).data
        assert data["results"] == []
        assert data["models_seen"] == [{"model": "gpt-test", "records": 2, "unpriced": 1, "has_price": False}]

    def test_crud_and_pricing_on_save(self, admin, member, instance, make_record, django_capture_on_commit_callbacks):
        InstanceAdmin.objects.create(instance=instance, user=admin[0], role=20)
        client = session_for(admin[0])
        record = make_record(member[0], input_tokens=1_000_000, model="gpt-test")
        # The task runs on commit; here, at once.
        with (
            mock.patch("plane.usage.tasks.price_unpriced_usage.delay", side_effect=price_unpriced_usage),
            django_capture_on_commit_callbacks(execute=True),
        ):
            res = client.post(
                PRICES,
                {"model": " GPT-Test ", "input_per_million": "1.25", "output_per_million": "10"},
                format="json",
            )
        assert res.status_code == 201, res.data
        assert res.data["model"] == "gpt-test" and res.data["cached_input_per_million"] is None
        record.refresh_from_db()
        assert record.cost_usd == Decimal("1.250000")
        assert client.post(PRICES, {"model": "gpt-test"}, format="json").status_code == 400
        assert client.post(PRICES, {"model": "x", "input_per_million": "-1"}, format="json").status_code == 400
        price_id = res.data["id"]
        res = client.patch(f"{PRICES}{price_id}/", {"output_per_million": "12"}, format="json")
        assert res.status_code == 200 and res.data["output_per_million"] == 12.0
        assert client.delete(f"{PRICES}{price_id}/").status_code == 204
        record.refresh_from_db()
        # Deleting a price keeps the cost already estimated with it.
        assert record.cost_usd == Decimal("1.250000")
        assert client.get(f"{PRICES}{price_id}/").status_code == 404


AGENT_USAGE = "/api/internal/agent-usage/"


@pytest.fixture
def bridge(settings):
    settings.AGENT_BRIDGE_SECRET = BRIDGE_SECRET
    client = APIClient()
    client.credentials(HTTP_X_AGENT_BRIDGE_SECRET=BRIDGE_SECRET)
    return client


@pytest.fixture
def agent(db):
    return AgentDefinition.objects.create(name="Maia", slug=f"maia-{uuid.uuid4().hex[:6]}", adapter="claude")


@pytest.mark.contract
@pytest.mark.django_db
class TestAgentsPageReports:
    def body(self, user, workspace, agent, **usage):
        return {
            "user_id": str(user.id),
            "workspace_slug": workspace.slug,
            "agent_id": str(agent.id),
            "usage": usage or {"model": "claude-opus-5-5", "input_tokens": 10, "output_tokens": 5, "duration_ms": 800},
        }

    def test_a_turn_is_recorded_for_the_person(self, bridge, member, workspace, agent):
        res = bridge.post(AGENT_USAGE, self.body(member[0], workspace, agent), format="json")
        assert res.status_code == 204, getattr(res, "data", None)
        record = UsageRecord.objects.get()
        assert (record.kind, record.source, record.member, record.agent, record.agent_name, record.agent_id) == (
            "agent_turn",
            "agents_page",
            member[0],
            "claude",
            "Maia",
            agent.id,
        )
        assert (record.input_tokens, record.duration_ms, record.turns) == (10, 800, 1)

    def test_only_the_bridge(self, settings, member, workspace, agent):
        settings.AGENT_BRIDGE_SECRET = BRIDGE_SECRET
        client = APIClient()
        client.credentials(HTTP_X_AGENT_BRIDGE_SECRET="wrong")
        assert client.post(AGENT_USAGE, self.body(member[0], workspace, agent), format="json").status_code in (401, 403)
        assert member[1].post(AGENT_USAGE, self.body(member[0], workspace, agent), format="json").status_code in (
            401,
            403,
        )
        assert not UsageRecord.objects.exists()

    def test_unknown_people_workspaces_and_agents_are_404(self, bridge, member, outsider_user, workspace, agent):
        for body in (
            {**self.body(member[0], workspace, agent), "user_id": str(uuid.uuid4())},
            {**self.body(member[0], workspace, agent), "workspace_slug": "nope"},
            {**self.body(member[0], workspace, agent), "agent_id": "not-an-id"},
            self.body(outsider_user, workspace, agent),
        ):
            assert bridge.post(AGENT_USAGE, body, format="json").status_code == 404
        assert not UsageRecord.objects.exists()

    def test_a_bad_report_is_400(self, bridge, member, workspace, agent):
        body = self.body(member[0], workspace, agent, input_tokens=-5)
        assert bridge.post(AGENT_USAGE, body, format="json").status_code == 400

    def test_a_report_sent_again_with_its_id_records_the_turn_once(self, bridge, member, workspace, agent):
        body = {**self.body(member[0], workspace, agent), "report_id": "turn-1:abc"}
        for _ in range(3):
            assert bridge.post(AGENT_USAGE, body, format="json").status_code == 204
        assert UsageRecord.objects.filter(report_id="turn-1:abc").count() == 1
        # Another turn, and a turn without an id (an older bridge), are each their own record.
        assert bridge.post(AGENT_USAGE, {**body, "report_id": "turn-2"}, format="json").status_code == 204
        plain = self.body(member[0], workspace, agent)
        assert bridge.post(AGENT_USAGE, plain, format="json").status_code == 204
        assert bridge.post(AGENT_USAGE, plain, format="json").status_code == 204
        assert UsageRecord.objects.count() == 4

    def test_the_same_report_id_in_another_workspace_is_another_turn(
        self, bridge, member, workspace, other_workspace, agent
    ):
        from plane.db.models import WorkspaceMember

        other = other_workspace["workspace"]
        WorkspaceMember.objects.create(workspace=other, member=member[0], role=15)
        for slug in (workspace.slug, other.slug):
            body = {**self.body(member[0], workspace, agent), "workspace_slug": slug, "report_id": "same"}
            assert bridge.post(AGENT_USAGE, body, format="json").status_code == 204
        assert UsageRecord.objects.filter(report_id="same").count() == 2

    @pytest.mark.parametrize("report_id", ["", "x" * 65, "has space", 12, ["a"], "émoji"])
    def test_a_bad_report_id_is_400(self, bridge, member, workspace, agent, report_id):
        body = {**self.body(member[0], workspace, agent), "report_id": report_id}
        assert bridge.post(AGENT_USAGE, body, format="json").status_code == 400
        assert not UsageRecord.objects.exists()


@pytest.fixture
def outsider_user(db):
    from plane.db.models import User

    return User.objects.create(email="nobody@example.com", username="nobody-here")
