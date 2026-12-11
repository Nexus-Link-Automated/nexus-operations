# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Whose rights a rule acts with, what an agent session may change, and how a run survives a lost worker, a busy
project and a receiver that answers too much."""

from datetime import timedelta
from unittest import mock

import pytest
from django.db import OperationalError
from django.utils import timezone

from plane.automation import engine, tasks
from plane.automation.models import AutomationRule, AutomationRun, RunStatus
from plane.db.models import IssueComment, Project, ProjectMember
from plane.db.models.api import AGENT_SESSION_TOKEN_LABEL

from .conftest import ADMIN, GUEST, FakeResponse, client_for, make_rule

CODING = [{"type": "start_coding_job", "config": {"job_action": "fix_bug", "agent": "codex"}}]
WEBHOOK = {"type": "call_webhook", "config": {"url": "https://hooks.example.com/in", "secret": "s" * 20}}


@pytest.fixture
def public_dns():
    with mock.patch("plane.utils.ip_address.validate_url") as validate:
        yield validate


@pytest.mark.contract
class TestCodingJobOwner:
    def test_whoever_changes_what_a_coding_rule_does_becomes_its_owner(
        self, admin, make_user, workspace, project, rules_url
    ):
        rule = make_rule(project, owner=admin[0], trigger_type="manual", actions=CODING)
        other, client = make_user(ADMIN, workspace=workspace, project=project)
        url = rules_url(project.id, f"{rule.id}/")
        # A rename does not change what the rule does: the owner stays.
        assert client.patch(url, {"name": "Renamed"}, format="json").status_code == 200
        rule.refresh_from_db()
        assert rule.owner_id == admin[0].id
        # Making it fire on every new work item would start jobs on the owner's machines: it now runs as the editor.
        res = client.patch(url, {"trigger_type": "work_item_created"}, format="json")
        assert res.status_code == 200, res.data
        rule.refresh_from_db()
        assert rule.owner_id == other.id and str(res.data["owner"]) == str(other.id)

    def test_a_rule_without_a_coding_job_keeps_its_owner(self, admin, make_user, workspace, project, rules_url):
        rule = make_rule(project, owner=admin[0])
        _, client = make_user(ADMIN, workspace=workspace, project=project)
        res = client.patch(rules_url(project.id, f"{rule.id}/"), {"trigger_type": "manual"}, format="json")
        assert res.status_code == 200, res.data
        rule.refresh_from_db()
        assert rule.owner_id == admin[0].id

    def test_owner_demoted_to_guest_can_no_longer_start_jobs(self, admin, issue, project, eager):
        from plane.coding.models import CodingJob, ProjectCodingSettings

        ProjectCodingSettings.objects.create(project=project, enabled=True, repo_url="https://github.com/example/app")
        rule = make_rule(project, owner=admin[0], trigger_type="manual", actions=CODING)
        ProjectMember.objects.filter(project=project, member=admin[0]).update(role=GUEST)
        with eager.flow():
            run = engine.start_manual(rule, admin[0], issue)
        run.refresh_from_db()
        assert run.status == RunStatus.FAILED and "no longer" in run.action_results[0]["error"]
        assert not CodingJob.objects.exists()


@pytest.mark.contract
class TestAgentSessions:
    def test_cannot_make_a_webhook_rule_fire_on_other_events(self, admin, project, rules_url, public_dns):
        res = admin[1].post(
            rules_url(project.id),
            {"name": "Out", "trigger_type": "manual", "actions": [WEBHOOK]},
            format="json",
        )
        assert res.status_code == 201, res.data
        rule_id = res.data["id"]
        url = rules_url(project.id, f"{rule_id}/")
        agent = client_for(admin[0], label=AGENT_SESSION_TOKEN_LABEL)
        for change in (
            {"trigger_type": "comment_added"},
            {"conditions": {"all": [{"field": "priority", "op": "eq", "value": "urgent"}]}},
            {"run_on_automation_events": True},
        ):
            res = agent.patch(url, change, format="json")
            assert res.status_code == 403 and res.data["code"] == "AGENT_SESSION_NOT_ALLOWED", change
        rule = AutomationRule.objects.get(pk=rule_id)
        assert rule.trigger_type == "manual" and rule.conditions == {} and rule.run_on_automation_events is False
        # Renaming or switching it off is still fine.
        assert agent.patch(url, {"name": "Out (old)", "enabled": False}, format="json").status_code == 200
        # A person may.
        assert admin[1].patch(url, {"trigger_type": "comment_added"}, format="json").status_code == 200


@pytest.mark.contract
class TestWorkspaceRuleProjects:
    def test_create_work_item_only_in_a_project_the_saver_is_in(self, admin, workspace, project, rules_url):
        elsewhere = Project.objects.create(name="Legal", identifier="LEG", workspace=workspace, network=0)
        body = {
            "name": "Daily triage",
            "trigger_type": "schedule",
            "trigger_config": {"cron": "0 9 * * *"},
            "actions": [{"type": "create_work_item", "config": {"project_id": str(elsewhere.id), "name": "Triage"}}],
        }
        res = admin[1].post(rules_url(None), body, format="json")
        assert res.status_code == 400 and "actions[0].config.project_id" in res.data["errors"]
        # Nor through a dry run, which would show the project's name.
        res = admin[1].post(rules_url(None, "test/"), body, format="json")
        assert res.status_code == 400
        body["actions"][0]["config"]["project_id"] = str(project.id)
        assert admin[1].post(rules_url(None), body, format="json").status_code == 201


@pytest.mark.contract
class TestHourlyLimit:
    def test_runs_whose_conditions_did_not_hold_do_not_count(self, admin, project, eager):
        rule = make_rule(
            project,
            owner=admin[0],
            max_runs_per_hour=2,
            conditions={"all": [{"field": "name", "op": "contains", "value": "outage"}]},
        )
        for name in ("one", "two", "three", "Outage in EU"):
            # Each in its own flow, so each run has been carried out before the next event comes.
            with eager.flow():
                res = admin[1].post(
                    f"/api/v1/workspaces/{project.workspace.slug}/projects/{project.id}/work-items/",
                    {"name": name},
                    format="json",
                )
                assert res.status_code == 201
        statuses = list(AutomationRun.objects.filter(rule=rule).order_by("created_at").values_list("status", flat=True))
        assert statuses == ["not_matched"] * 3 + ["succeeded"]
        rule.refresh_from_db()
        assert rule.rate_limited_count == 0


@pytest.mark.contract
class TestLostWorker:
    def test_a_done_action_is_logged_with_it(self, admin, issue, project, eager):
        """The worker dies right after an action: the action and its log line are kept or lost together, so the
        recovered run does not comment twice."""
        rule = make_rule(
            project,
            owner=admin[0],
            trigger_type="manual",
            actions=[{"type": "add_comment", "config": {"text": "Seen"}}],
        )
        run = engine.start_manual(rule, admin[0], issue)
        real_save = AutomationRun.save
        died = []

        def save(self, *args, **kwargs):
            if "action_results" in (kwargs.get("update_fields") or []) and not died:
                died.append(True)
                raise OperationalError("server closed the connection unexpectedly")
            return real_save(self, *args, **kwargs)

        with mock.patch.object(AutomationRun, "save", save), eager.flow(), pytest.raises(OperationalError):
            engine.execute(run.id)
        assert not IssueComment.objects.filter(issue=issue).exists()
        # The lost-run recovery takes it up again once it is stale.
        AutomationRun.objects.filter(pk=run.id).update(updated_at=timezone.now() - timedelta(minutes=10))
        with eager.flow():
            engine.execute(run.id)
        run.refresh_from_db()
        assert run.status == RunStatus.SUCCEEDED, run.action_results
        assert IssueComment.objects.filter(issue=issue).count() == 1

    def test_a_database_error_puts_the_run_back_for_the_retry(self, admin, issue, project):
        rule = make_rule(project, owner=admin[0], trigger_type="manual")
        run = engine.start_manual(rule, admin[0], issue)
        AutomationRun.objects.filter(pk=run.id).update(status=RunStatus.RUNNING, attempts=1)

        class Retry(Exception):
            pass

        with (
            mock.patch.object(engine, "execute", side_effect=OperationalError("gone")),
            mock.patch.object(tasks.execute_automation_run, "retry", side_effect=Retry),
            pytest.raises(Retry),
        ):
            tasks.execute_automation_run(str(run.id))
        run.refresh_from_db()
        assert run.status == RunStatus.QUEUED
        # So the retry runs it instead of taking it for a duplicate delivery.
        engine.execute(run.id)
        run.refresh_from_db()
        assert run.status == RunStatus.SUCCEEDED


@pytest.mark.contract
class TestWebhookAnswer:
    def test_only_the_start_of_a_large_answer_is_read(self, admin, issue, project, eager):
        rule = make_rule(project, owner=admin[0], trigger_type="manual", actions=[WEBHOOK])

        def endless():
            while True:
                yield b"x" * 1024

        answer = FakeResponse(200, chunks=endless())
        with mock.patch("plane.utils.url_security.pinned_fetch", return_value=answer) as fetch, eager.flow():
            run = engine.start_manual(rule, admin[0], issue)
        run.refresh_from_db()
        assert run.status == RunStatus.SUCCEEDED, run.action_results
        assert fetch.call_args.kwargs["stream"] is True and answer.closed
        assert run.action_results[0]["detail"]["response"] == "x" * 500


@pytest.mark.contract
class TestDispatchCost:
    def test_whether_a_bot_made_the_change_is_asked_once_per_event(
        self, admin, issue, project, django_assert_max_num_queries
    ):
        for index in range(5):
            make_rule(
                project,
                owner=admin[0],
                name=f"Rule {index}",
                trigger_type="work_item_updated",
                trigger_config={"field": "name", "to": f"never {index}"},
            )
        event = {
            "id": "activity:x",
            "kind": "work_item.updated",
            "workspace_id": str(project.workspace_id),
            "project_id": str(project.id),
            "issue_id": str(issue.id),
            "actor_id": str(admin[0].id),
            "changes": [{"field": "priority", "old": "none", "new": "high"}],
            "automation": None,
        }
        # The work item, the rules, and whether the actor is the bot: not one query per rule.
        with django_assert_max_num_queries(3):
            assert engine.dispatch(event) == []


@pytest.mark.contract
class TestManualRunsWithOthersRights:
    @pytest.mark.parametrize("actions", [CODING, [WEBHOOK]], ids=["coding_job", "webhook"])
    def test_only_admins_or_the_owner_run_them_by_hand(
        self, actions, admin, member, make_user, workspace, issue, project, rules_url
    ):
        rule = make_rule(project, owner=admin[0], trigger_type="manual", actions=actions)
        url = rules_url(project.id, f"{rule.id}/run/")
        body = {"work_item_id": str(issue.id)}
        res = member[1].post(url, body, format="json")
        assert res.status_code == 403 and res.data["code"] == "RULE_RUN_NOT_ALLOWED"
        assert not AutomationRun.objects.filter(rule=rule).exists()
        # A dry run changes nothing and stays open to members.
        assert member[1].post(rules_url(project.id, f"{rule.id}/test/"), body, format="json").status_code == 200
        # The owner, and another project admin, may.
        with mock.patch.object(tasks.execute_automation_run, "delay"):
            assert admin[1].post(url, body, format="json").status_code == 202
            _, other_admin = make_user(ADMIN, workspace=workspace, project=project)
            assert other_admin.post(url, body, format="json").status_code == 202
        # A member who owns such a rule (it was theirs before a demotion, say) may still run their own.
        rule.owner = member[0]
        rule.save()
        with mock.patch.object(tasks.execute_automation_run, "delay"):
            assert member[1].post(url, body, format="json").status_code == 202

    def test_members_still_run_rules_that_act_as_the_bot(self, admin, member, issue, project, rules_url):
        rule = make_rule(project, owner=admin[0], trigger_type="manual")
        with mock.patch.object(tasks.execute_automation_run, "delay"):
            res = member[1].post(
                rules_url(project.id, f"{rule.id}/run/"), {"work_item_id": str(issue.id)}, format="json"
            )
        assert res.status_code == 202, res.data


@pytest.mark.contract
class TestPartialPatch:
    def test_only_changed_fields_keep_the_stored_actions(self, admin, project, rules_url, public_dns):
        """The web app sends only what changed (and trigger_config with a new trigger type); the stored actions,
        with their write-only secret, are checked again and kept."""
        res = admin[1].post(
            rules_url(project.id),
            {"name": "Out", "trigger_type": "manual", "actions": [WEBHOOK, *CODING]},
            format="json",
        )
        assert res.status_code == 201, res.data
        url = rules_url(project.id, f"{res.data['id']}/")
        for change in (
            {"name": "Out 2"},
            {"enabled": False},
            {"trigger_type": "work_item_created", "trigger_config": {}},
            {"conditions": {"all": [{"field": "priority", "op": "eq", "value": "high"}]}},
            {"trigger_config": {}},
        ):
            res = admin[1].patch(url, change, format="json")
            assert res.status_code == 200, (change, res.data)
        rule = AutomationRule.objects.get(pk=res.data["id"])
        assert rule.actions[0]["config"]["secret"] == "s" * 20 and rule.trigger_type == "work_item_created"
        assert rule.owner_id == admin[0].id
