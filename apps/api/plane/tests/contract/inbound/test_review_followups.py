# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Follow-ups from the web review: the sender's address on intake items, duplicates only of undecided items, form
health and the public form's title."""

import json
import time
from unittest import mock

import pytest
from rest_framework.test import APIClient

from plane.db.models import IntakeIssue, Issue
from plane.inbound import forms, triage
from plane.inbound.models import ChannelKind, ChannelStatus, IntakeSuggestion, SuggestionStatus
from plane.inbound.processing import process_raw

from .conftest import email_bytes, session_for
from .test_triage import good_answer, url as suggestion_url


def intake_url(workspace, project, suffix=""):
    return f"/api/workspaces/{workspace.slug}/projects/{project.id}/intake-issues/{suffix}"


def results(res):
    return res.data["results"] if isinstance(res.data, dict) and "results" in res.data else res.data


@pytest.fixture
def emailed(make_channel):
    channel = make_channel()
    return process_raw(channel, email_bytes(sender="Ann <ann@acme.test>")).message.intake_issue


@pytest.mark.contract
class TestSenderAddress:
    def test_list_and_detail_show_the_sender(self, create_user, workspace, project, emailed):
        client = session_for(create_user)
        res = client.get(intake_url(workspace, project))
        assert res.status_code == 200, res.data
        row = next(item for item in results(res) if str(item["id"]) == str(emailed.id))
        assert row["source"] == "EMAIL" and row["source_email"] == "ann@acme.test"
        res = client.get(intake_url(workspace, project, f"{emailed.issue_id}/"))
        assert res.status_code == 200 and res.data["source_email"] == "ann@acme.test"

    def test_member_sees_it_guest_does_not(self, member, guest, workspace, project, emailed):
        res = session_for(member[0]).get(intake_url(workspace, project))
        assert [item["source_email"] for item in results(res)] == ["ann@acme.test"]
        # A guest sees only the intake items they created: an emailed one is not among them.
        res = session_for(guest[0]).get(intake_url(workspace, project))
        assert res.status_code == 200 and results(res) == []
        res = session_for(guest[0]).get(intake_url(workspace, project, f"{emailed.issue_id}/"))
        assert res.status_code in (400, 403, 404)
        assert "ann@acme.test" not in json.dumps(res.data, default=str)

    def test_read_only(self, create_user, workspace, project, emailed):
        res = session_for(create_user).patch(
            intake_url(workspace, project, f"{emailed.issue_id}/"), {"source_email": "x@evil.test"}, format="json"
        )
        assert res.status_code == 200, res.data
        assert IntakeIssue.objects.get(pk=emailed.pk).source_email == "ann@acme.test"


@pytest.fixture
def duplicate(make_channel, project):
    Issue.objects.create(name="Login page crashes on submit", project=project, workspace=project.workspace)
    channel = make_channel()
    item = process_raw(
        channel, email_bytes(subject="Login crashes again", text="The login page crashes when I submit.")
    ).message.intake_issue
    stub = mock.MagicMock(side_effect=lambda task, prompt: (good_answer(prompt), "stub"))
    with mock.patch.object(triage, "llm_configured", return_value=True), mock.patch.object(triage, "_ask", stub):
        triage.triage(item.id, channel.id)
    return item, IntakeSuggestion.objects.get(intake_issue=item, kind="duplicate")


@pytest.mark.contract
class TestDuplicateOnlyOfUndecidedItems:
    @pytest.mark.parametrize("decided", [1, -1, 2])
    def test_accepted_declined_or_duplicate_refused(self, admin, workspace, project, duplicate, decided):
        item, row = duplicate
        IntakeIssue.objects.filter(pk=item.pk).update(status=decided)
        res = admin[1].post(suggestion_url(workspace, project, item.issue_id, f"{row.id}/apply/"))
        assert res.status_code == 409 and res.data["code"] == "INTAKE_NOT_PENDING"
        assert IntakeIssue.objects.get(pk=item.pk).status == decided
        assert IntakeSuggestion.objects.get(pk=row.pk).status == SuggestionStatus.OPEN

    def test_snoozed_allowed(self, admin, workspace, project, duplicate):
        item, row = duplicate
        IntakeIssue.objects.filter(pk=item.pk).update(status=0)
        res = admin[1].post(suggestion_url(workspace, project, item.issue_id, f"{row.id}/apply/"))
        assert res.status_code == 200 and IntakeIssue.objects.get(pk=item.pk).status == 2


@pytest.mark.contract
class TestForm:
    def test_submission_marks_the_channel_ok(self, make_channel):
        form = make_channel(ChannelKind.FORM)
        assert form.status == ChannelStatus.NEW
        body = {
            "token": forms.start_token(form, now=time.time() - 10),
            "values": {"subject": "Export fails", "email": "ann@acme.test"},
        }
        res = APIClient().post(f"/api/public/inbound-forms/{form.form_anchor}/submit/", body, format="json")
        assert res.status_code == 200, res.data
        form.refresh_from_db()
        assert form.status == ChannelStatus.OK and form.last_success_at is not None

    def test_cleared_title_does_not_show_the_channel_name(self, make_channel):
        form = make_channel(ChannelKind.FORM, name="Internal: angry customers")
        form.form_title = ""
        form.save()
        res = APIClient().get(f"/api/public/inbound-forms/{form.form_anchor}/")
        assert res.status_code == 200 and res.data["title"] == forms.DEFAULT_TITLE
        assert "Internal" not in json.dumps(res.data)
