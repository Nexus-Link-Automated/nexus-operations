# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""/inbound-channels/: project admins manage channels; secrets are write-only; both mounts behave the same."""

import pytest

from plane.inbound.models import ChannelKind, ChannelStatus, InboundChannel, InboundMessage, MessageResult
from plane.inbound.secrets import decrypt, hash_token

from .conftest import ADMIN, MEMBER, session_for

IMAP = {
    "kind": "imap",
    "name": "Support mailbox",
    "imap_host": "imap.example.com",
    "imap_username": "support@example.com",
    "imap_password": "hunter2-very-secret",
}
SECRET_STRINGS = ("hunter2-very-secret", "mg-signing-key-123")


def _no_secrets(body):
    text = str(body)
    for secret in SECRET_STRINGS:
        assert secret not in text
    for key in ("imap_password", "imap_password_encrypted", "mailgun_signing_key", "webhook_token_hash"):
        assert key not in body


@pytest.mark.contract
class TestPermissions:
    def test_admin_creates_and_lists(self, admin, project, channels_url):
        res = admin[1].post(channels_url(project.id), IMAP, format="json")
        assert res.status_code == 201, res.data
        assert res.data["has_password"] is True and res.data["status"] == ChannelStatus.NEW
        _no_secrets(res.data)
        listed = admin[1].get(channels_url(project.id))
        assert listed.status_code == 200 and [c["id"] for c in listed.data] == [res.data["id"]]
        _no_secrets(listed.data[0])

    @pytest.mark.parametrize("who", ["member", "guest"])
    def test_members_and_guests_cannot_read_or_write(self, request, who, project, channels_url, make_channel):
        channel = make_channel()
        client = request.getfixturevalue(who)[1]
        assert client.get(channels_url(project.id)).status_code == 403
        assert client.get(channels_url(project.id, f"{channel.id}/")).status_code == 403
        assert client.post(channels_url(project.id), IMAP, format="json").status_code == 403
        assert client.patch(channels_url(project.id, f"{channel.id}/"), {"name": "x"}, format="json").status_code == 403
        assert client.delete(channels_url(project.id, f"{channel.id}/")).status_code == 403
        assert client.post(channels_url(project.id, f"{channel.id}/rotate/")).status_code == 403
        assert client.get(channels_url(project.id, f"{channel.id}/messages/")).status_code == 403

    def test_not_in_project(self, outsider, project, channels_url):
        res = outsider[1].get(channels_url(project.id))
        assert res.status_code == 403

    def test_not_in_workspace(self, other_workspace, project, channels_url):
        assert other_workspace["client"].get(channels_url(project.id)).status_code == 403

    def test_other_workspace_project_is_404(self, admin, other_workspace, channels_url):
        assert admin[1].get(channels_url(other_workspace["project"].id)).status_code in (403, 404)

    def test_channel_of_another_project_is_404(self, admin, project, other_workspace, channels_url, make_channel):
        foreign = make_channel(target=other_workspace["project"])
        assert admin[1].get(channels_url(project.id, f"{foreign.id}/")).status_code == 404

    def test_workspace_admin_who_is_project_member(self, make_user, workspace, project, channels_url):
        _, client = make_user(ADMIN, workspace=workspace, project=project, project_role=MEMBER)
        assert client.get(channels_url(project.id)).status_code == 200

    def test_session_routes(self, create_user, project, channels_url):
        client = session_for(create_user)
        res = client.post(channels_url(project.id, base="/api"), IMAP, format="json")
        assert res.status_code == 201, res.data
        assert client.get(channels_url(project.id, base="/api")).status_code == 200

    def test_bot_admin_reads_but_cannot_write(self, make_user, workspace, project, channels_url, make_channel):
        channel = make_channel()
        _, bot = make_user(ADMIN, workspace=workspace, project=project, is_bot=True)
        assert bot.get(channels_url(project.id)).status_code == 200
        res = bot.post(channels_url(project.id), IMAP, format="json")
        assert res.status_code == 403 and res.data["code"] == "BOT_NOT_ALLOWED"
        res = bot.patch(channels_url(project.id, f"{channel.id}/"), {"name": "x"}, format="json")
        assert res.status_code == 403


@pytest.mark.contract
class TestSecrets:
    def test_password_stored_encrypted_and_never_returned(self, admin, project, channels_url):
        res = admin[1].post(channels_url(project.id), IMAP, format="json")
        channel = InboundChannel.objects.get(pk=res.data["id"])
        assert channel.imap_password_encrypted and "hunter2" not in channel.imap_password_encrypted
        assert decrypt(channel.imap_password_encrypted) == "hunter2-very-secret"
        detail = admin[1].get(channels_url(project.id, f"{channel.id}/"))
        _no_secrets(detail.data)

    def test_patch_keeps_unsent_password_and_clears_blank(self, admin, project, channels_url):
        res = admin[1].post(channels_url(project.id), IMAP, format="json")
        url = channels_url(project.id, f"{res.data['id']}/")
        res = admin[1].patch(url, {"imap_folder": "Support"}, format="json")
        assert res.status_code == 200 and res.data["has_password"] is True and res.data["imap_folder"] == "Support"
        res = admin[1].patch(url, {"imap_password": ""}, format="json")
        assert res.status_code == 400  # a mailbox needs a password
        res = admin[1].patch(url, {"imap_password": "new-pass"}, format="json")
        assert res.status_code == 200
        assert decrypt(InboundChannel.objects.get(pk=res.data["id"]).imap_password_encrypted) == "new-pass"

    def test_webhook_token_shown_once_and_hashed(self, admin, project, channels_url):
        res = admin[1].post(
            channels_url(project.id),
            {
                "kind": "webhook",
                "name": "Postmark",
                "webhook_format": "mailgun",
                "mailgun_signing_key": "mg-signing-key-123",
            },
            format="json",
        )
        assert res.status_code == 201, res.data
        token = res.data["token"]
        channel = InboundChannel.objects.get(pk=res.data["id"])
        assert channel.webhook_token_hash == hash_token(token) and token not in str(channel.__dict__)
        assert res.data["has_signing_key"] is True and res.data["webhook_path"].endswith(f"{channel.id}/")
        detail = admin[1].get(channels_url(project.id, f"{channel.id}/"))
        assert "token" not in detail.data
        _no_secrets(detail.data)
        rotated = admin[1].post(channels_url(project.id, f"{channel.id}/rotate/"))
        assert rotated.status_code == 200 and rotated.data["token"] != token
        channel.refresh_from_db()
        assert channel.webhook_token_hash == hash_token(rotated.data["token"])

    def test_rotate_form_address(self, admin, project, channels_url, make_channel):
        form = make_channel(ChannelKind.FORM)
        res = admin[1].post(channels_url(project.id, f"{form.id}/rotate/"))
        assert res.status_code == 200 and res.data["form_anchor"] != form.form_anchor

    def test_rotate_imap_refused(self, admin, project, channels_url, make_channel):
        imap = make_channel(ChannelKind.IMAP)
        res = admin[1].post(channels_url(project.id, f"{imap.id}/rotate/"))
        assert res.status_code == 400 and res.data["code"] == "NOTHING_TO_ROTATE"


@pytest.mark.contract
class TestValidation:
    def test_unknown_field(self, admin, project, channels_url):
        res = admin[1].post(channels_url(project.id), {**IMAP, "imap_pasword": "x"}, format="json")
        assert res.status_code == 400 and "imap_pasword" in res.data["errors"]

    def test_field_of_another_kind(self, admin, project, channels_url):
        res = admin[1].post(channels_url(project.id), {**IMAP, "webhook_format": "postmark"}, format="json")
        assert res.status_code == 400 and res.data["code"] == "FIELD_NOT_FOR_KIND"

    def test_required_imap_fields(self, admin, project, channels_url):
        res = admin[1].post(channels_url(project.id), {"kind": "imap", "name": "x"}, format="json")
        assert res.status_code == 400 and set(res.data["errors"]) == {"imap_host", "imap_username", "imap_password"}

    def test_kind_required_and_immutable(self, admin, project, channels_url, make_channel):
        assert admin[1].post(channels_url(project.id), {"name": "x"}, format="json").status_code == 400
        channel = make_channel()
        res = admin[1].patch(channels_url(project.id, f"{channel.id}/"), {"kind": "imap"}, format="json")
        assert res.status_code == 400

    @pytest.mark.parametrize("host", ["imap://x.com", "x.com:993", "a b", "user@x.com"])
    def test_bad_host(self, admin, project, channels_url, host):
        res = admin[1].post(channels_url(project.id), {**IMAP, "imap_host": host}, format="json")
        assert res.status_code == 400 and "imap_host" in res.data["errors"]

    def test_poll_interval_minimum(self, admin, project, channels_url):
        res = admin[1].post(channels_url(project.id), {**IMAP, "poll_interval_seconds": 10}, format="json")
        assert res.status_code == 400

    def test_size_cap(self, admin, project, channels_url, settings):
        settings.INBOUND_MAX_MESSAGE_BYTES = 2048
        res = admin[1].post(channels_url(project.id), {**IMAP, "max_message_bytes": 4096}, format="json")
        assert res.status_code == 400 and "max_message_bytes" in res.data["errors"]

    def test_intake_must_be_on(self, admin, project, channels_url):
        project.intake_view = False
        project.save()
        res = admin[1].post(channels_url(project.id), IMAP, format="json")
        assert res.status_code == 409 and res.data["code"] == "INTAKE_DISABLED"

    def test_bad_form_fields(self, admin, project, channels_url):
        res = admin[1].post(
            channels_url(project.id),
            {
                "kind": "form",
                "name": "Bugs",
                "form_fields": [
                    {"id": "a", "label": "A", "type": "number"},
                    {"id": "b", "label": "B", "type": "select", "options": []},
                    {"id": "c", "label": "C", "type": "textarea", "maps_to": "title"},
                    {"id": "website", "label": "W", "type": "text"},
                ],
            },
            format="json",
        )
        assert res.status_code == 400
        assert set(res.data["errors"]) == {"form_fields[0]", "form_fields[1]", "form_fields[2]", "form_fields[3]"}


@pytest.mark.contract
class TestLifecycle:
    def test_patch_resets_backoff_and_delete_is_hard(self, admin, project, channels_url, make_channel):
        channel = make_channel(ChannelKind.IMAP)
        InboundChannel.objects.filter(pk=channel.pk).update(
            status=ChannelStatus.ERROR, consecutive_failures=4, last_error="LOGIN failed"
        )
        InboundMessage.objects.create(
            workspace=project.workspace,
            project=project,
            channel=channel,
            message_id="a@b",
            result=MessageResult.CREATED,
        )
        res = admin[1].patch(channels_url(project.id, f"{channel.id}/"), {"imap_password": "fixed"}, format="json")
        assert res.status_code == 200 and res.data["status"] == ChannelStatus.NEW and res.data["last_error"] == ""
        assert admin[1].delete(channels_url(project.id, f"{channel.id}/")).status_code == 204
        assert not InboundChannel.all_objects.filter(pk=channel.pk).exists()
        assert InboundMessage.objects.get(message_id="a@b").channel_id is None

    def test_messages_log(self, admin, project, channels_url, make_channel):
        channel = make_channel()
        for n in range(3):
            InboundMessage.objects.create(
                workspace=project.workspace,
                project=project,
                channel=channel,
                message_id=f"{n}@x",
                sender_email="a@b.c",
                result=MessageResult.AUTO_REPLY,
            )
        res = admin[1].get(channels_url(project.id, f"{channel.id}/messages/"))
        assert res.status_code == 200 and len(res.data["results"]) == 3 and res.data["next_before"] is None
        assert res.data["results"][0]["result"] == "auto_reply"

    def test_poll_now(self, admin, project, channels_url, make_channel, tasks):
        channel = make_channel(ChannelKind.IMAP)
        res = admin[1].post(channels_url(project.id, f"{channel.id}/poll/"))
        assert res.status_code == 202
        tasks.poll.delay.assert_called_once_with(str(channel.id))
        webhook = make_channel()
        assert admin[1].post(channels_url(project.id, f"{webhook.id}/poll/")).status_code == 400

    def test_connection_test_reports_errors(self, admin, project, channels_url, make_channel):
        channel = make_channel(ChannelKind.IMAP, imap_host="127.0.0.1")
        res = admin[1].post(channels_url(project.id, f"{channel.id}/test/"))
        # Loopback is refused before any connection is made.
        assert res.status_code == 200 and res.data["ok"] is False and "not allowed" in res.data["error"]
