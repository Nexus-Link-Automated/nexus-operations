# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Public web forms: what the page sees, submissions, spam protection and size limits."""

import time
from unittest import mock

import pytest
from rest_framework.test import APIClient

from plane.db.models import IntakeIssue
from plane.inbound import forms
from plane.inbound.models import ChannelKind, InboundMessage, MessageSource
from plane.nexus.models import (
    Customer,
    CustomerRequest,
    WorkItemProperty,
    WorkItemPropertyOption,
    WorkItemPropertyValue,
)


@pytest.fixture
def anon():
    return APIClient()


@pytest.fixture
def form(make_channel):
    channel = make_channel(
        ChannelKind.FORM,
        form_description="Tell us what broke.",
        form_success_message="Thanks, we are on it.",
        form_min_fill_seconds=3,
    )
    return channel


def form_url(channel, suffix=""):
    return f"/api/public/inbound-forms/{channel.form_anchor}/{suffix}"


def started(channel, seconds_ago=10):
    return forms.start_token(channel, now=time.time() - seconds_ago)


def answers(**values):
    return {"subject": "Export fails", "email": "ann@acme.test", "details": "Line one\nLine <two>", **values}


@pytest.mark.contract
class TestPublicPage:
    def test_shows_only_the_form(self, anon, form, project, workspace):
        res = anon.get(form_url(form))
        assert res.status_code == 200, res.data
        body = res.data
        assert body["title"] == form.form_title and body["description"] == "Tell us what broke."
        assert [f["id"] for f in body["fields"]] == ["subject", "email", "details"]
        assert all("maps_to" not in f for f in body["fields"])
        text = str(body)
        for secret in (
            str(project.id),
            project.name,
            project.identifier,
            workspace.slug,
            str(workspace.id),
            str(form.id),
        ):
            assert secret not in text
        assert body["honeypot"] == "website" and body["token"]

    def test_unknown_or_closed_form_is_404(self, anon, form, project):
        assert anon.get("/api/public/inbound-forms/nope/").status_code == 404
        form.is_enabled = False
        form.save()
        assert anon.get(form_url(form)).status_code == 404
        form.is_enabled = True
        form.save()
        project.intake_view = False
        project.save()
        assert anon.get(form_url(form)).status_code == 404

    def test_other_channel_kinds_have_no_page(self, anon, make_channel):
        webhook = make_channel()
        assert anon.get(f"/api/public/inbound-forms/{webhook.id}/").status_code == 404


@pytest.mark.contract
class TestSubmit:
    def test_creates_intake_item(self, anon, form, tasks, commit):
        with commit():
            res = anon.post(form_url(form, "submit/"), {"token": started(form), "values": answers()}, format="json")
        assert res.status_code == 200, res.data
        assert res.data == {"message": "Thanks, we are on it."}
        intake = IntakeIssue.objects.get()
        issue = intake.issue
        assert issue.name == "Export fails" and intake.source == "FORMS" and intake.source_email == "ann@acme.test"
        assert "<p>Line one</p><p>Line &lt;two&gt;</p>" in issue.description_html
        row = InboundMessage.objects.get()
        assert row.source == MessageSource.FORM and row.issue_id == issue.id and row.channel_id == form.id
        assert tasks.activity_types() == ["issue.activity.created"]
        tasks.triage.delay.assert_called_once()

    def test_answers_without_mapping_are_listed(self, anon, make_channel):
        channel = make_channel(
            ChannelKind.FORM,
            form_fields=[
                {"id": "area", "label": "Area", "type": "select", "options": ["Billing", "App"], "required": True},
                {"id": "urgent", "label": "Urgent?", "type": "checkbox"},
                {"id": "name", "label": "Name <b>", "type": "text"},
            ],
        )
        res = anon.post(
            form_url(channel, "submit/"),
            {"token": started(channel), "values": {"area": "App", "urgent": True, "name": "<script>x</script>"}},
            format="json",
        )
        assert res.status_code == 200, res.data
        issue = IntakeIssue.objects.get().issue
        assert issue.name.endswith(": new submission")
        assert "<strong>Area:</strong> App" in issue.description_html
        assert "<strong>Urgent?:</strong> Yes" in issue.description_html
        assert "Name &lt;b&gt;" in issue.description_html and "<script>" not in issue.description_html

    def test_custom_properties(self, anon, make_channel, workspace):
        team = WorkItemProperty.objects.create(workspace=workspace, display_name="Team", property_type="OPTION")
        WorkItemPropertyOption.objects.create(workspace=workspace, property=team, name="Web")
        version = WorkItemProperty.objects.create(workspace=workspace, display_name="Version", property_type="TEXT")
        flag = WorkItemProperty.objects.create(workspace=workspace, display_name="Paying", property_type="BOOLEAN")
        channel = make_channel(
            ChannelKind.FORM,
            form_fields=[
                {"id": "team", "label": "Team", "type": "select", "options": ["Web"], "maps_to": f"property:{team.id}"},
                {"id": "version", "label": "Version", "type": "text", "maps_to": f"property:{version.id}"},
                {"id": "paying", "label": "Paying", "type": "checkbox", "maps_to": f"property:{flag.id}"},
            ],
        )
        res = anon.post(
            form_url(channel, "submit/"),
            {"token": started(channel), "values": {"team": "Web", "version": "2.1", "paying": True}},
            format="json",
        )
        assert res.status_code == 200, res.data
        values = {v.property_id: v for v in WorkItemPropertyValue.objects.all()}
        assert values[team.id].value_option.name == "Web"
        assert values[version.id].value_text == "2.1" and values[flag.id].value_boolean is True

    def test_property_mapping_validated_on_save(self, admin, project, channels_url, workspace, other_workspace):
        text = WorkItemProperty.objects.create(workspace=workspace, display_name="Notes", property_type="TEXT")
        foreign = WorkItemProperty.objects.create(
            workspace=other_workspace["workspace"], display_name="X", property_type="TEXT"
        )
        body = {
            "kind": "form",
            "name": "F",
            "form_fields": [
                {"id": "a", "label": "A", "type": "checkbox", "maps_to": f"property:{text.id}"},
                {"id": "b", "label": "B", "type": "text", "maps_to": f"property:{foreign.id}"},
            ],
        }
        res = admin[1].post(channels_url(project.id), body, format="json")
        assert res.status_code == 400 and set(res.data["errors"]) == {"form_fields[0]", "form_fields[1]"}

    def test_customer_linked_by_email(self, anon, form, workspace):
        acme = Customer.objects.create(workspace=workspace, name="Acme", email="ann@acme.test")
        anon.post(form_url(form, "submit/"), {"token": started(form), "values": answers()}, format="json")
        row = InboundMessage.objects.get()
        assert row.customer_id == acme.id and CustomerRequest.objects.filter(customer=acme).count() == 1

    @pytest.mark.parametrize(
        "values,field",
        [
            ({"subject": ""}, "subject"),
            ({"email": "not-an-email"}, "email"),
            ({"subject": "x" * 501}, "subject"),
            ({"details": "x" * 10001}, "details"),
            ({"subject": 12}, "subject"),
        ],
    )
    def test_invalid_answers(self, anon, form, values, field):
        res = anon.post(form_url(form, "submit/"), {"token": started(form), "values": answers(**values)}, format="json")
        assert res.status_code == 400 and field in res.data["errors"]
        assert not IntakeIssue.objects.exists()

    def test_unknown_field(self, anon, form):
        res = anon.post(
            form_url(form, "submit/"), {"token": started(form), "values": answers(extra="x")}, format="json"
        )
        assert res.status_code == 400 and "extra" in res.data["errors"]


@pytest.mark.contract
class TestSpam:
    def test_honeypot_gets_fake_success(self, anon, form):
        res = anon.post(
            form_url(form, "submit/"),
            {"token": started(form), "values": answers(), "website": "http://spam.example"},
            format="json",
        )
        assert res.status_code == 200 and res.data["message"] == "Thanks, we are on it."
        assert not IntakeIssue.objects.exists() and not InboundMessage.objects.exists()

    def test_too_fast(self, anon, form):
        res = anon.post(
            form_url(form, "submit/"), {"token": started(form, seconds_ago=1), "values": answers()}, format="json"
        )
        assert res.status_code == 400 and res.data["code"] == "TOO_FAST"

    @pytest.mark.parametrize("token", ["", "garbage", None])
    def test_missing_or_forged_token(self, anon, form, token):
        res = anon.post(form_url(form, "submit/"), {"token": token, "values": answers()}, format="json")
        assert res.status_code == 400 and res.data["code"] == "FORM_TOKEN_INVALID"

    def test_token_of_another_form(self, anon, form, make_channel):
        other = make_channel(ChannelKind.FORM)
        res = anon.post(form_url(form, "submit/"), {"token": started(other), "values": answers()}, format="json")
        assert res.status_code == 400 and res.data["code"] == "FORM_TOKEN_INVALID"

    def test_expired_token(self, anon, form):
        long_ago = time.time() - 2 * forms.TOKEN_MAX_AGE_SECONDS
        with mock.patch("django.core.signing.time.time", return_value=long_ago):
            token = forms.start_token(form, now=long_ago)
        res = anon.post(form_url(form, "submit/"), {"token": token, "values": answers()}, format="json")
        assert res.status_code == 400 and res.data["code"] == "FORM_EXPIRED"

    def test_per_ip_rate_limit(self, anon, form):
        form.form_hourly_limit_per_ip = 2
        form.save()
        codes = [
            anon.post(
                form_url(form, "submit/"), {"token": started(form), "values": answers()}, format="json"
            ).status_code
            for _ in range(3)
        ]
        assert codes == [200, 200, 429]
        other_ip = APIClient(REMOTE_ADDR="198.51.100.7")
        res = other_ip.post(form_url(form, "submit/"), {"token": started(form), "values": answers()}, format="json")
        assert res.status_code == 200
        assert IntakeIssue.objects.count() == 3

    def test_body_size_limit(self, anon, form):
        res = anon.post(
            form_url(form, "submit/"),
            {"token": started(form), "values": answers(details="x" * (forms.MAX_SUBMISSION_BYTES + 10))},
            format="json",
        )
        assert res.status_code == 413

    def test_json_only(self, anon, form):
        res = anon.post(form_url(form, "submit/"), {"token": started(form), "subject": "x"})
        assert res.status_code == 415

    def test_rotated_address_closes_old_one(self, anon, form):
        from plane.inbound import channels

        old = form.form_anchor
        channels.rotate(form)
        assert anon.get(f"/api/public/inbound-forms/{old}/").status_code == 404
