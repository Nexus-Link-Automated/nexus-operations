# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""GitHub link-back settings on /coding-settings/, and the webhook status at /coding-settings/github/."""

from unittest import mock

import pytest
from django.core.cache import cache
from rest_framework.test import APIClient

from plane.coding import bot_members, github
from plane.coding.models import DeliveryStatus, GitHubDelivery, ProjectCodingSettings
from plane.db.models import ProjectMember

from .conftest import ADMIN, MEMBER, make_state
from .fake_github import APP_ID, FakeGitHub, make_key
from .github_payloads import SECRET


@pytest.fixture
def status_url(workspace):
    def url(project_id, base="/api/v1"):
        return f"{base}/workspaces/{workspace.slug}/projects/{project_id}/coding-settings/github/"

    return url


@pytest.fixture
def fake(settings):
    cache.delete_pattern("coding:github:*")
    pem, public = make_key()
    settings.GITHUB_APP_ID = APP_ID
    settings.GITHUB_APP_PRIVATE_KEY = pem
    gh = FakeGitHub(public)
    gh.add_repo("example", "app")
    with mock.patch.object(github, "_transport", gh.transport):
        yield gh
    cache.delete_pattern("coding:github:*")


@pytest.mark.contract
class TestLinkBackSettings:
    def test_defaults(self, member, project, settings_url):
        body = member[1].get(settings_url(project.id)).data
        assert (body["retry_on_ci_failure"], body["ci_retry_limit"]) == (False, 1)
        assert (body["follow_up_on_review"], body["follow_up_limit"], body["issue_sync"]) == (False, 3, False)
        assert body["done_state"] is None and body["columns"]["done"] is None
        assert body["issue_sync_error"] == ""

    def test_done_resolves_to_the_first_completed_state(self, member, project, settings_url):
        done = make_state(project, "Done", group="completed", sequence=10)
        make_state(project, "Shipped", group="completed", sequence=20)
        body = member[1].get(settings_url(project.id)).data
        assert body["columns"]["done"] == {"id": str(done.id), "name": "Done", "chosen": False}

    def test_admin_sets_everything(self, admin, project, settings_url, coding_settings):
        shipped = make_state(project, "Shipped", group="completed")
        project.intake_view = True
        project.save()
        body = {
            "done_state": str(shipped.id),
            "retry_on_ci_failure": True,
            "ci_retry_limit": 2,
            "follow_up_on_review": True,
            "follow_up_limit": 4,
            "issue_sync": True,
        }
        res = admin[1].patch(settings_url(project.id), body, format="json")
        assert res.status_code == 200, res.data
        assert res.data["columns"]["done"] == {"id": str(shipped.id), "name": "Shipped", "chosen": True}
        stored = ProjectCodingSettings.objects.get(project=project)
        assert (stored.done_state_id, stored.ci_retry_limit, stored.follow_up_limit) == (shipped.id, 2, 4)
        assert stored.retry_on_ci_failure and stored.follow_up_on_review and stored.issue_sync
        # Back to the default done state.
        res = admin[1].patch(settings_url(project.id), {"done_state": None}, format="json")
        assert res.data["done_state"] is None

    @pytest.mark.parametrize(
        "body",
        [
            {"ci_retry_limit": 0},
            {"ci_retry_limit": 6},
            {"follow_up_limit": 0},
            {"follow_up_limit": 11},
            {"retry_on_ci_failure": "sometimes"},
            {"done_state": "not-a-uuid"},
        ],
    )
    def test_invalid_values(self, admin, project, settings_url, coding_settings, body):
        assert admin[1].patch(settings_url(project.id), body, format="json").status_code == 400

    def test_done_state_must_be_of_this_project(self, admin, project, settings_url, other_workspace):
        theirs = make_state(other_workspace["project"], "Done", group="completed")
        res = admin[1].patch(settings_url(project.id), {"done_state": str(theirs.id)}, format="json")
        assert res.status_code == 400 and "done_state" in res.data["errors"]

    def test_issue_sync_needs_intake(self, admin, project, settings_url, coding_settings):
        res = admin[1].patch(settings_url(project.id), {"issue_sync": True}, format="json")
        assert res.status_code == 400 and "Intake" in str(res.data["errors"]["issue_sync"])

    def test_turning_issue_sync_off_clears_its_error(self, admin, project, settings_url, coding_settings):
        ProjectCodingSettings.objects.filter(pk=coding_settings.pk).update(
            issue_sync=True, issue_sync_error="cannot close"
        )
        res = admin[1].patch(settings_url(project.id), {"issue_sync": False}, format="json")
        assert res.status_code == 200 and res.data["issue_sync_error"] == ""

    def test_members_guests_and_bots_cannot_change_them(self, member, guest, workspace, project, settings_url):
        bot, token = bot_members.create_bot(workspace, "Helper", MEMBER)
        ProjectMember.objects.create(project=project, member=bot.user, role=MEMBER, is_active=True)
        bot_client = APIClient()
        bot_client.credentials(HTTP_X_API_KEY=token)
        for client in (member[1], guest[1], bot_client):
            res = client.patch(settings_url(project.id), {"retry_on_ci_failure": True}, format="json")
            assert res.status_code == 403
        assert not ProjectCodingSettings.objects.filter(retry_on_ci_failure=True).exists()

    def test_session_route(self, create_user, project, settings_url, coding_settings):
        client = APIClient()
        client.force_authenticate(user=create_user)
        res = client.patch(settings_url(project.id, base="/api"), {"follow_up_on_review": True}, format="json")
        assert res.status_code == 200 and res.data["follow_up_on_review"] is True

    def test_another_workspace_is_404(self, admin, settings_url, other_workspace):
        res = admin[1].patch(settings_url(other_workspace["project"].id), {"issue_sync": True}, format="json")
        assert res.status_code == 404


@pytest.mark.contract
class TestWebhookStatus:
    def test_admin_sees_the_status(self, admin, project, status_url, coding_settings, settings):
        settings.GITHUB_APP_WEBHOOK_SECRET = SECRET
        GitHubDelivery.objects.create(
            delivery_id="a", event="check_suite", action="completed", repo="example/app", status="ignored", result="x"
        )
        GitHubDelivery.objects.create(
            delivery_id="b",
            event="pull_request",
            action="closed",
            repo="example/app",
            status=DeliveryStatus.PROCESSED,
            result="A pull request was merged: the work item was moved.",
            project=project,
        )
        GitHubDelivery.objects.create(delivery_id="c", event="issues", action="opened", repo="other/repo")
        res = admin[1].get(status_url(project.id))
        assert res.status_code == 200, res.data
        body = res.data
        assert body["webhook_configured"] is True and body["webhook_url"].endswith("/api/v1/github/webhook/")
        assert body["repo"] == "example/app"
        assert body["last_delivery"]["delivery_id"] == "b"
        assert body["last_project_delivery"]["result"] == "A pull request was merged: the work item was moved."
        assert set(body["events"]) == {"pull_request", "check_suite", "check_run", "pull_request_review", "issues"}
        assert body["permissions"] == {}

    def test_without_a_secret(self, admin, project, status_url, coding_settings, settings):
        settings.GITHUB_APP_WEBHOOK_SECRET = ""
        body = admin[1].get(status_url(project.id)).data
        assert body["webhook_configured"] is False and body["last_delivery"] is None

    def test_another_projects_result_is_not_shown(self, admin, project, status_url, coding_settings, other_workspace):
        GitHubDelivery.objects.create(
            delivery_id="theirs",
            event="pull_request",
            repo="example/app",
            status=DeliveryStatus.PROCESSED,
            result="A pull request was merged: the work item was moved.",
            project=other_workspace["project"],
        )
        body = admin[1].get(status_url(project.id)).data
        assert body["last_delivery"]["result"] == "Handled for another project linked to this repository."
        assert body["last_project_delivery"] is None

    def test_the_app_permissions_each_setting_needs(self, admin, project, status_url, coding_settings, fake):
        ProjectCodingSettings.objects.filter(pk=coding_settings.pk).update(
            retry_on_ci_failure=True, follow_up_on_review=True, issue_sync=True
        )
        fake.repos["example/app"].app_permissions["issues"] = "read"
        body = admin[1].get(status_url(project.id)).data
        assert body["permissions"]["checks"]["status"] == "ok"
        assert body["permissions"]["pull_requests"]["status"] == "ok"
        assert body["permissions"]["issues"]["status"] == "missing"

    @pytest.mark.parametrize("who", ["member", "guest"])
    def test_only_project_admins(self, request, project, status_url, who):
        client = request.getfixturevalue(who)[1]
        assert client.get(status_url(project.id)).status_code == 403

    def test_workspace_admin_who_is_a_project_member_counts_as_admin(self, make_user, workspace, project, status_url):
        _, client = make_user(ADMIN, workspace=workspace, project=project, project_role=MEMBER)
        assert client.get(status_url(project.id)).status_code == 200

    def test_outsiders_and_other_workspaces(self, admin, make_user, project, status_url, other_workspace):
        _, outsider = make_user(ADMIN, workspace=other_workspace["workspace"])
        assert outsider.get(status_url(project.id)).status_code == 403
        assert admin[1].get(status_url(other_workspace["project"].id)).status_code == 404

    def test_bot_member_is_refused(self, workspace, project, status_url):
        bot, token = bot_members.create_bot(workspace, "Helper", MEMBER)
        ProjectMember.objects.create(project=project, member=bot.user, role=MEMBER, is_active=True)
        client = APIClient()
        client.credentials(HTTP_X_API_KEY=token)
        assert client.get(status_url(project.id)).status_code == 403

    def test_session_route(self, create_user, project, status_url):
        client = APIClient()
        client.force_authenticate(user=create_user)
        assert client.get(status_url(project.id, base="/api")).status_code == 200
