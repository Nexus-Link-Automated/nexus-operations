# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""The GitHub App's webhook endpoint: only signed deliveries are taken, each once, and handled in a task."""

from unittest import mock

import pytest

from plane.coding import tasks as coding_tasks
from plane.coding.linkback import process_delivery
from plane.coding.models import DeliveryStatus, GitHubDelivery
from plane.coding.retention import purge

from .github_payloads import SECRET, deliver, issue_event, pull_request_closed


@pytest.fixture
def secret(settings):
    settings.GITHUB_APP_WEBHOOK_SECRET = SECRET
    return SECRET


@pytest.fixture
def queued():
    with mock.patch.object(coding_tasks.process_github_delivery, "delay") as delay:
        yield delay


@pytest.mark.contract
class TestSignature:
    def test_a_signed_delivery_is_recorded_and_queued(self, db, secret, queued, django_capture_on_commit_callbacks):
        with django_capture_on_commit_callbacks(execute=True):
            res = deliver("pull_request", pull_request_closed(), delivery="d-1")
        assert res.status_code == 202, res.content
        assert res.json() == {"delivery": "d-1", "status": "queued", "duplicate": False}
        delivery = GitHubDelivery.objects.get(delivery_id="d-1")
        assert (delivery.event, delivery.action, delivery.repo) == ("pull_request", "closed", "example/app")
        assert delivery.payload["number"] == 1
        queued.assert_called_once_with(str(delivery.pk))

    def test_an_invalid_signature_is_refused(self, db, secret, queued):
        res = deliver("pull_request", pull_request_closed(), secret="not-the-secret")
        assert res.status_code == 401 and res.json()["code"] == "SIGNATURE_INVALID"
        assert not GitHubDelivery.objects.exists() and not queued.called

    def test_a_tampered_body_is_refused(self, db, secret, queued):
        from .github_payloads import sign

        signature = sign(b'{"action": "opened"}', SECRET)
        res = deliver("pull_request", pull_request_closed(), signature=signature)
        assert res.status_code == 401 and res.json()["code"] == "SIGNATURE_INVALID"

    @pytest.mark.parametrize("signature", [False, "sha1=abc", "", "sha256="])
    def test_a_missing_or_other_signature_is_refused(self, db, secret, queued, signature):
        res = deliver("pull_request", pull_request_closed(), signature=signature)
        assert res.status_code == 401
        assert not GitHubDelivery.objects.exists()

    def test_everything_is_refused_without_a_secret(self, db, settings, queued):
        settings.GITHUB_APP_WEBHOOK_SECRET = ""
        # Even a delivery "signed" with an empty key.
        res = deliver("pull_request", pull_request_closed(), secret="")
        assert res.status_code == 503 and res.json()["code"] == "WEBHOOK_NOT_CONFIGURED"
        assert not GitHubDelivery.objects.exists() and not queued.called

    def test_a_signature_with_non_ascii_characters_is_refused_not_an_error(self, db, secret, queued):
        res = deliver("pull_request", pull_request_closed(), signature="sha256=" + "\u00e9" * 64)
        assert res.status_code == 401 and res.json()["code"] == "SIGNATURE_INVALID"

    def test_a_large_body_is_refused_before_its_signature_is_checked(self, db, secret, queued, settings):
        settings.GITHUB_WEBHOOK_MAX_BODY_BYTES = 4096
        payload = issue_event(body="x" * 5000)
        res = deliver("issues", payload)
        assert res.status_code == 413 and res.json()["code"] == "PAYLOAD_TOO_LARGE"
        # Unsigned or wrongly signed makes no difference: nothing is recorded.
        assert deliver("issues", payload, secret="wrong").status_code == 413
        assert not GitHubDelivery.objects.exists() and not queued.called
        assert deliver("issues", issue_event()).status_code == 202

    def test_without_a_secret_even_a_large_body_is_503(self, db, settings, queued):
        settings.GITHUB_APP_WEBHOOK_SECRET = ""
        settings.GITHUB_WEBHOOK_MAX_BODY_BYTES = 4096
        assert deliver("issues", issue_event(body="x" * 5000)).status_code == 503

    def test_no_session_or_token_is_needed_or_used(self, db, secret, queued, create_user):
        # A logged-in session changes nothing: the signature is the only proof.
        from rest_framework.test import APIClient

        client = APIClient()
        client.force_authenticate(create_user)
        res = client.post("/api/v1/github/webhook/", b"{}", content_type="application/json")
        assert res.status_code == 401

    def test_only_post(self, db, secret):
        from rest_framework.test import APIClient

        assert APIClient().get("/api/v1/github/webhook/").status_code == 405


@pytest.mark.contract
class TestDeliveries:
    def test_a_replayed_delivery_is_taken_once(self, db, secret, queued, django_capture_on_commit_callbacks):
        with django_capture_on_commit_callbacks(execute=True):
            first = deliver("pull_request", pull_request_closed(), delivery="same")
            second = deliver("pull_request", pull_request_closed(), delivery="same")
        assert first.status_code == 202
        assert second.status_code == 200 and second.json()["duplicate"] is True
        assert GitHubDelivery.objects.filter(delivery_id="same").count() == 1
        assert queued.call_count == 1

    def test_a_failed_delivery_can_be_redelivered(self, db, secret, queued, django_capture_on_commit_callbacks):
        with django_capture_on_commit_callbacks(execute=True):
            deliver("pull_request", pull_request_closed(), delivery="again")
        GitHubDelivery.objects.filter(delivery_id="again").update(status=DeliveryStatus.FAILED, payload={})
        with django_capture_on_commit_callbacks(execute=True):
            res = deliver("pull_request", pull_request_closed(), delivery="again")
        assert res.status_code == 202 and res.json()["duplicate"] is False
        delivery = GitHubDelivery.objects.get(delivery_id="again")
        assert delivery.status == DeliveryStatus.QUEUED and delivery.payload["number"] == 1
        assert queued.call_count == 2

    def test_events_the_crm_does_not_act_on_are_ignored_without_their_payload(self, db, secret, queued):
        res = deliver("push", {"ref": "refs/heads/main", "repository": {"full_name": "example/app"}})
        assert res.status_code == 200 and res.json()["status"] == "ignored"
        delivery = GitHubDelivery.objects.get()
        assert delivery.payload == {} and "does not act on push" in delivery.result
        assert not queued.called

    def test_ping(self, db, secret, queued):
        res = deliver("ping", {"zen": "Keep it logically awesome.", "hook_id": 1})
        assert res.status_code == 200
        assert GitHubDelivery.objects.get().result == "Ping received."

    @pytest.mark.parametrize(
        "headers,code",
        [({"HTTP_X_GITHUB_DELIVERY": ""}, "DELIVERY_ID_MISSING"), ({"HTTP_X_GITHUB_EVENT": ""}, "EVENT_MISSING")],
    )
    def test_headers_are_required(self, db, secret, headers, code):
        import json

        from rest_framework.test import APIClient

        from .github_payloads import sign

        body = json.dumps(pull_request_closed()).encode()
        base = {
            "HTTP_X_GITHUB_EVENT": "pull_request",
            "HTTP_X_GITHUB_DELIVERY": "x-1",
            "HTTP_X_HUB_SIGNATURE_256": sign(body, SECRET),
        }
        res = APIClient().post("/api/v1/github/webhook/", body, content_type="application/json", **{**base, **headers})
        assert res.status_code == 400 and res.json()["code"] == code

    def test_a_body_that_is_not_an_object_is_refused(self, db, secret):
        from rest_framework.test import APIClient

        from .github_payloads import sign

        body = b"[1, 2]"
        res = APIClient().post(
            "/api/v1/github/webhook/",
            body,
            content_type="application/json",
            HTTP_X_GITHUB_EVENT="issues",
            HTTP_X_GITHUB_DELIVERY="x-2",
            HTTP_X_HUB_SIGNATURE_256=sign(body, SECRET),
        )
        assert res.status_code == 400 and res.json()["code"] == "PAYLOAD_INVALID"

    def test_handling_is_recorded_and_the_payload_dropped(self, db, secret, queued, django_capture_on_commit_callbacks):
        with django_capture_on_commit_callbacks(execute=True):
            deliver("issues", issue_event(), delivery="i-1")
        delivery = GitHubDelivery.objects.get(delivery_id="i-1")
        assert process_delivery(delivery.pk) == DeliveryStatus.IGNORED
        delivery.refresh_from_db()
        assert delivery.payload == {} and delivery.processed_at is not None
        assert delivery.result == "No project syncs this repository's issues."
        # Handled once: a second run of the task does nothing.
        assert process_delivery(delivery.pk) is None

    def test_a_crash_is_recorded_as_failed(self, db, secret, queued, django_capture_on_commit_callbacks):
        with django_capture_on_commit_callbacks(execute=True):
            deliver("issues", issue_event(), delivery="boom")
        delivery = GitHubDelivery.objects.get(delivery_id="boom")
        with mock.patch.dict("plane.coding.linkback.HANDLERS", {"issues": mock.Mock(side_effect=RuntimeError("x"))}):
            assert process_delivery(delivery.pk) == DeliveryStatus.FAILED
        delivery.refresh_from_db()
        assert delivery.status == DeliveryStatus.FAILED and "redeliver" in delivery.result

    def test_repositories_of_owners_the_app_is_not_allowed_for_are_ignored(
        self, db, secret, settings, queued, django_capture_on_commit_callbacks
    ):
        settings.GITHUB_APP_ALLOWED_OWNERS = "someone-else"
        with django_capture_on_commit_callbacks(execute=True):
            deliver("issues", issue_event(), delivery="owner")
        delivery = GitHubDelivery.objects.get(delivery_id="owner")
        assert process_delivery(delivery.pk) == DeliveryStatus.IGNORED
        delivery.refresh_from_db()
        assert "not allowed" in delivery.result

    def test_old_deliveries_are_purged(self, db, secret, queued):
        from datetime import timedelta

        from django.utils import timezone

        deliver("ping", {"zen": "z"}, delivery="old")
        deliver("ping", {"zen": "z"}, delivery="new")
        GitHubDelivery.objects.filter(delivery_id="old").update(created_at=timezone.now() - timedelta(days=15))
        assert purge()["deliveries"] == 1
        assert list(GitHubDelivery.objects.values_list("delivery_id", flat=True)) == ["new"]


@pytest.mark.contract
def test_handled_keys_are_kept_longer_than_deliveries(db):
    from datetime import timedelta

    from django.utils import timezone

    from plane.coding.models import GitHubHandledEvent

    GitHubHandledEvent.objects.create(key="review:example/app:1")
    GitHubHandledEvent.objects.create(key="review:example/app:2")
    old, recent = timezone.now() - timedelta(days=91), timezone.now() - timedelta(days=30)
    GitHubHandledEvent.objects.filter(key="review:example/app:1").update(created_at=old)
    GitHubHandledEvent.objects.filter(key="review:example/app:2").update(created_at=recent)
    assert purge()["handled"] == 1
    assert list(GitHubHandledEvent.objects.values_list("key", flat=True)) == ["review:example/app:2"]
