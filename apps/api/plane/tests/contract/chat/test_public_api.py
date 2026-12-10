# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Nexus Messages on the public API: /api/v1/workspaces/<slug>/chat/, with personal access tokens.

Most tests run twice, through the web app's routes (a session) and through the public API (a token), and expect the
same answer: both mount the same views (`plane.chat.views.base`). What only the public API does (tokens, scoping,
refusing agent sessions, bot members) is tested on its own.
"""

import re
from datetime import timedelta
from uuid import uuid4

import pytest
from django.core.cache import cache
from django.utils import timezone
from rest_framework.test import APIClient

from plane.chat.models import Channel, ChannelKind, ChannelMember, ChannelMemberRole, ChatGuestPermission, Message
from plane.coding.bot_members import create_bot
from plane.db.models import Notification, User, WorkspaceMember
from plane.db.models.api import AGENT_SESSION_TOKEN_LABEL, APIToken
from plane.settings.common import _CHAT_RATE_LIMIT_DEFAULTS

from .conftest import GUEST, MEMBER, Actor

BODY = {"body_html": "<p>hello</p>"}


@pytest.fixture(autouse=True)
def reset_api_key_throttle():
    """The public API's per-token limit counts in the shared cache, which outlives a test."""
    cache.delete_pattern("api_key:*")
    yield
    cache.delete_pattern("api_key:*")


def token_client(user, workspace=None, label="test"):
    token = APIToken.objects.create(user=user, label=label, workspace=workspace, token=f"tok-{uuid4().hex}")
    client = APIClient()
    client.credentials(HTTP_X_API_KEY=token.token)
    return client


class Mount:
    """One way in: the web app's routes with the actor's session, or the public API with a token of theirs."""

    def __init__(self, kind, workspace):
        self.kind = kind
        self.workspace = workspace
        self._clients = {}

    def __repr__(self):
        return self.kind

    def client(self, actor):
        if self.kind == "session":
            return actor.client
        if actor.user.id not in self._clients:
            self._clients[actor.user.id] = token_client(actor.user)
        return self._clients[actor.user.id]

    def url(self, suffix="", slug=None):
        prefix = "/api/v1" if self.kind == "pat" else "/api"
        return f"{prefix}/workspaces/{slug or self.workspace.slug}/chat/{suffix}"

    def get(self, actor, suffix, params=None, slug=None):
        return self.client(actor).get(self.url(suffix, slug), params or {})

    def post(self, actor, suffix, body=None, slug=None):
        return self.client(actor).post(self.url(suffix, slug), body or {}, format="json")

    def patch(self, actor, suffix, body=None):
        return self.client(actor).patch(self.url(suffix), body or {}, format="json")

    def delete(self, actor, suffix):
        return self.client(actor).delete(self.url(suffix))


@pytest.fixture(params=["session", "pat"])
def api(request, workspace):
    """Each test that takes it runs through the web app's routes and through the public API."""
    return Mount(request.param, workspace)


@pytest.fixture
def pat(workspace):
    return Mount("pat", workspace)


@pytest.fixture
def session(workspace):
    return Mount("session", workspace)


@pytest.fixture
def bot(workspace):
    """A bot member (an EmployAI agent's account), with the token it was given."""
    member, token = create_bot(workspace, "Ops Bot", MEMBER)
    client = APIClient()
    client.credentials(HTTP_X_API_KEY=token)
    return Actor(member.user, client)


def in_order(messages):
    """`messages`, a second apart in that order: pages are ordered by (created_at, id)."""
    start = timezone.now() - timedelta(hours=1)
    for n, message in enumerate(messages):
        message.created_at = start + timedelta(seconds=n)
        Message.objects.filter(pk=message.pk).update(created_at=message.created_at)
    return messages


def ids(response):
    assert response.status_code == 200, response.content
    return {str(row["id"]) for row in response.data}


# ── authentication ─────────────────────────────────────────────────────────────


@pytest.mark.contract
class TestTokens:
    def test_no_token_is_401(self, pat, workspace):
        res = APIClient().get(pat.url("channels/"))
        assert res.status_code == 401

    def test_an_unknown_token_is_refused(self, pat):
        """403, as everywhere on Plane's public API: its token authentication sends no WWW-Authenticate."""
        client = APIClient()
        client.credentials(HTTP_X_API_KEY="not-a-token")
        res = client.get(pat.url("channels/"))
        assert res.status_code == 403 and "not valid" in str(res.data)

    def test_an_expired_token_is_refused(self, pat, member):
        token = APIToken.objects.create(user=member.user, label="old", expired_at=timezone.now() - timedelta(days=1))
        client = APIClient()
        client.credentials(HTTP_X_API_KEY=token.token)
        assert client.get(pat.url("channels/")).status_code == 403

    def test_someone_outside_the_workspace_is_403(self, pat, outsider, make_channel):
        channel = make_channel()
        assert pat.get(outsider, "channels/").status_code == 403
        assert pat.get(outsider, f"channels/{channel.id}/messages/").status_code == 403
        assert pat.post(outsider, f"channels/{channel.id}/messages/", BODY).status_code == 403
        assert not Message.objects.exists()

    def test_a_member_who_left_the_workspace_is_403(self, pat, member, workspace):
        WorkspaceMember.objects.filter(workspace=workspace, member=member.user).update(is_active=False)
        assert pat.get(member, "channels/").status_code == 403

    def test_a_deactivated_account_is_refused(self, pat, member, make_channel):
        channel = make_channel(members=[member.user])
        client = token_client(member.user)
        assert client.get(pat.url("channels/")).status_code == 200
        User.objects.filter(pk=member.user.pk).update(is_active=False)
        assert client.get(pat.url("channels/")).status_code in (401, 403)
        assert client.post(pat.url(f"channels/{channel.id}/messages/"), BODY, format="json").status_code in (401, 403)
        assert not Message.objects.exists()

    def test_a_revoked_token_is_refused(self, pat, member):
        token = APIToken.objects.create(user=member.user, label="gone", token=f"tok-{uuid4().hex}")
        client = APIClient()
        client.credentials(HTTP_X_API_KEY=token.token)
        assert client.get(pat.url("channels/")).status_code == 200
        APIToken.objects.filter(pk=token.pk).update(is_active=False)
        assert client.get(pat.url("channels/")).status_code in (401, 403)

    def test_a_token_scoped_to_another_workspace_is_refused(self, pat, member, other_workspace, make_channel):
        channel = make_channel(members=[member.user])
        client = token_client(member.user, workspace=other_workspace)
        assert client.get(pat.url("channels/")).status_code == 403
        assert client.post(pat.url(f"channels/{channel.id}/messages/"), BODY, format="json").status_code == 403
        assert not Message.objects.exists()

    def test_a_token_scoped_to_this_workspace_works(self, pat, member, workspace):
        client = token_client(member.user, workspace=workspace)
        assert client.get(pat.url("channels/")).status_code == 200

    def test_another_workspaces_slug_is_403_even_with_its_channel(self, pat, member, foreign_channel, other_workspace):
        """A member of this workspace only: the other workspace's routes and channels are closed to them."""
        assert pat.get(member, "channels/", slug=other_workspace.slug).status_code == 403
        assert pat.get(member, f"channels/{foreign_channel.id}/").status_code == 404


@pytest.mark.contract
class TestAgentSessions:
    """An in-app agent's session token can't use Nexus Messages at all (see `ChatPublicEndpoint`)."""

    @pytest.fixture
    def agent_client(self, member, workspace):
        return token_client(member.user, workspace=workspace, label=AGENT_SESSION_TOKEN_LABEL)

    @pytest.mark.parametrize(
        ("method", "suffix"),
        [
            ("get", "me/"),
            ("get", "channels/"),
            ("get", "search/?q=secret"),
            ("get", "channels/{channel}/"),
            ("get", "channels/{channel}/messages/"),
            ("get", "channels/{channel}/members/"),
            ("post", "channels/"),
            ("post", "dms/"),
            ("post", "channels/{channel}/messages/"),
            ("post", "channels/{channel}/read/"),
            ("post", "channels/{channel}/leave/"),
            ("post", "channels/{channel}/members/"),
            ("patch", "channels/{channel}/"),
            ("post", "channels/{channel}/archive/"),
        ],
    )
    def test_every_route_refuses_it(self, pat, agent_client, make_channel, member, method, suffix):
        channel = make_channel(admins=[member.user])
        path = pat.url(suffix.format(channel=channel.id))
        res = getattr(agent_client, method)(path, {"body_html": "<p>x</p>", "name": "new"}, format="json")
        assert res.status_code == 403
        assert res.data == {"error": "An agent session cannot use Nexus Messages.", "code": "AGENT_SESSION_NOT_ALLOWED"}
        assert not Message.objects.exists()
        assert Channel.objects.count() == 1
        assert ChannelMember.objects.filter(channel=channel, user=member.user).exists()

    def test_the_same_person_with_their_own_token_is_fine(self, pat, member, make_channel):
        channel = make_channel(members=[member.user])
        assert pat.post(member, f"channels/{channel.id}/messages/", BODY).status_code == 201

    def test_every_route_and_method_of_the_public_mount_refuses_it(self, pat, agent_client, workspace):
        """Read off the URLconf, so a route added to `urls_api` later is covered without editing this test."""
        from django.urls import resolve

        from plane.chat import urls_api
        from plane.chat.views.base import ChatPublicEndpoint

        checked = 0
        for pattern in urls_api.urlpatterns:
            view = pattern.callback.view_class
            assert issubclass(view, ChatPublicEndpoint), view
            path = pat.url(re.sub(r"<[^>]+>", lambda _: str(uuid4()), str(pattern.pattern)))
            # The URL reaches this view through the root URLconf, not some other mount.
            assert resolve(path).func.view_class is view, path
            for method in ("get", "post", "put", "patch", "delete"):
                if not hasattr(view, method):
                    continue
                res = getattr(agent_client, method)(path, {"body_html": "<p>x</p>", "name": "n"}, format="json")
                assert res.status_code == 403, (method, path, res.content)
                assert res.data.get("code") == "AGENT_SESSION_NOT_ALLOWED", (method, path, res.data)
                checked += 1
        assert checked >= 20
        assert not Message.objects.exists() and not Channel.objects.exists()

    def test_the_web_app_routes_take_no_token_at_all(self, session, agent_client, member, make_channel):
        """The session mount reads no X-Api-Key, so an agent's token gets nowhere there either."""
        channel = make_channel(members=[member.user])
        res = agent_client.post(session.url(f"channels/{channel.id}/messages/"), BODY, format="json")
        assert res.status_code in (401, 403)
        assert not Message.objects.exists()


# ── me ─────────────────────────────────────────────────────────────────────────


@pytest.mark.contract
class TestMe:
    def test_a_member(self, api, member, workspace):
        res = api.get(member, "me/")
        assert res.status_code == 200
        assert res.data["workspace_id"] == str(workspace.id)
        assert res.data["workspace_role"] == MEMBER
        assert res.data["can_create_channels"] is True and res.data["can_open_dms"] is True
        assert res.data["can_mention_agents"] is True

    def test_a_guest(self, api, guest):
        res = api.get(guest, "me/")
        assert res.data["workspace_role"] == GUEST
        assert res.data["can_create_channels"] is False and res.data["can_open_dms"] is False
        assert res.data["can_add_agents"] is False

    def test_a_bot_member_has_no_agent_controls(self, pat, bot):
        res = bot.client.get(pat.url("me/"))
        assert res.status_code == 200
        assert res.data["can_create_channels"] is True
        assert res.data["can_add_agents"] is False
        assert res.data["can_mention_agents"] is False
        assert res.data["can_open_agent_dms"] is False


# ── channels ───────────────────────────────────────────────────────────────────


@pytest.mark.contract
class TestChannelList:
    def test_who_sees_what(self, api, member, member2, guest, make_channel, foreign_channel):
        public = make_channel()
        joined = make_channel(members=[member.user])
        private_mine = make_channel(kind=ChannelKind.PRIVATE, members=[member.user])
        private_theirs = make_channel(kind=ChannelKind.PRIVATE, members=[member2.user])
        guest_in = make_channel(members=[guest.user])

        assert ids(api.get(member, "channels/")) == {str(c.id) for c in (public, joined, private_mine, guest_in)}
        assert str(private_theirs.id) not in ids(api.get(member, "channels/"))
        assert str(foreign_channel.id) not in ids(api.get(member, "channels/"))
        # Guests see only the channels they are in.
        assert ids(api.get(guest, "channels/")) == {str(guest_in.id)}

    def test_mine_and_the_ones_to_browse(self, api, member, make_channel):
        public = make_channel()
        joined = make_channel(members=[member.user])
        private_mine = make_channel(kind=ChannelKind.PRIVATE, members=[member.user])

        assert ids(api.get(member, "channels/", {"member": "true"})) == {str(joined.id), str(private_mine.id)}
        assert ids(api.get(member, "channels/", {"member": "false"})) == {str(public.id)}
        assert api.get(member, "channels/", {"member": "maybe"}).status_code == 400

    def test_archived(self, api, member, make_channel):
        live = make_channel(members=[member.user])
        archived = make_channel(members=[member.user])
        Channel.objects.filter(pk=archived.pk).update(archived_at=timezone.now())
        assert ids(api.get(member, "channels/")) == {str(live.id)}
        assert ids(api.get(member, "channels/", {"archived": "true"})) == {str(archived.id)}
        assert api.get(member, "channels/", {"archived": "x"}).status_code == 400


@pytest.mark.contract
class TestChannelCreate:
    def test_a_member_creates_one_and_is_its_admin(self, api, member):
        res = api.post(member, "channels/", {"name": "ops", "description": "Operations", "kind": "private"})
        assert res.status_code == 201, res.content
        assert res.data["name"] == "ops" and res.data["kind"] == "private"
        assert res.data["is_member"] is True and res.data["my_role"] == ChannelMemberRole.ADMIN
        assert ChannelMember.objects.get(channel_id=res.data["id"]).user == member.user

    def test_a_guest_cannot(self, api, guest):
        res = api.post(guest, "channels/", {"name": "ops"})
        assert res.status_code == 403 and res.data == {"error": "Guests can't create channels."}
        assert not Channel.objects.exists()

    def test_validation(self, api, member, make_channel):
        make_channel(name="taken")
        assert api.post(member, "channels/", {}).status_code == 400
        assert api.post(member, "channels/", {"name": "  "}).status_code == 400
        assert api.post(member, "channels/", {"name": "TAKEN"}).status_code == 400
        assert api.post(member, "channels/", {"name": "x", "kind": "dm"}).status_code == 400
        assert Channel.objects.count() == 1


@pytest.mark.contract
class TestChannelDetail:
    def test_reading(self, api, member, member2, make_channel, foreign_channel):
        public = make_channel()
        private = make_channel(kind=ChannelKind.PRIVATE, members=[member2.user])
        res = api.get(member, f"channels/{public.id}/")
        assert res.status_code == 200 and res.data["is_member"] is False
        # Not leaked: a private channel you're not in, or another workspace's, is not found.
        assert api.get(member, f"channels/{private.id}/").status_code == 404
        assert api.get(member, f"channels/{foreign_channel.id}/").status_code == 404
        assert api.get(member, f"channels/{uuid4()}/").status_code == 404

    def test_a_dm_is_hidden_from_a_third_party(self, api, admin, member, member2, workspace):
        """Even from a workspace admin."""
        dm, _ = Channel.objects.get_or_create_dm(workspace, member.user, member2.user)
        for suffix in ("", "messages/", "members/"):
            assert api.get(admin, f"channels/{dm.id}/{suffix}").status_code == 404
        assert api.post(admin, f"channels/{dm.id}/messages/", BODY).status_code == 404
        assert api.post(admin, f"channels/{dm.id}/join/").status_code == 404

    def test_renaming_needs_a_channel_or_workspace_admin(self, api, admin, member, member2, make_channel):
        channel = make_channel(admins=[member.user], members=[member2.user])
        assert api.patch(member2, f"channels/{channel.id}/", {"name": "nope"}).status_code == 403
        res = api.patch(member, f"channels/{channel.id}/", {"name": "renamed", "description": "d"})
        assert res.status_code == 200 and res.data["name"] == "renamed"
        # A workspace admin who isn't in the public channel may too.
        assert api.patch(admin, f"channels/{channel.id}/", {"name": "again"}).data["name"] == "again"

    def test_a_dm_has_no_name(self, api, member, member2, workspace):
        dm, _ = Channel.objects.get_or_create_dm(workspace, member.user, member2.user)
        assert api.patch(member, f"channels/{dm.id}/", {"name": "x"}).status_code == 409

    def test_archiving_and_unarchiving(self, api, member, member2, make_channel):
        channel = make_channel(admins=[member.user], members=[member2.user])
        assert api.post(member2, f"channels/{channel.id}/archive/").status_code == 403
        res = api.post(member, f"channels/{channel.id}/archive/")
        assert res.status_code == 200 and res.data["archived_at"] is not None
        # Archived: readable, but takes no messages.
        assert api.get(member2, f"channels/{channel.id}/messages/").status_code == 200
        assert api.post(member2, f"channels/{channel.id}/messages/", BODY).status_code == 409
        res = api.delete(member, f"channels/{channel.id}/archive/")
        assert res.status_code == 200 and res.data["archived_at"] is None
        assert api.post(member2, f"channels/{channel.id}/messages/", BODY).status_code == 201


# ── membership ─────────────────────────────────────────────────────────────────


@pytest.mark.contract
class TestMembership:
    def test_joining_and_leaving_a_public_channel(self, api, member, make_channel):
        channel = make_channel()
        res = api.post(member, f"channels/{channel.id}/join/")
        assert res.status_code == 201 and res.data["is_member"] is True
        assert api.post(member, f"channels/{channel.id}/join/").status_code == 200
        assert api.post(member, f"channels/{channel.id}/leave/").status_code == 204
        assert not ChannelMember.objects.filter(channel=channel, user=member.user).exists()

    def test_a_private_channel_cant_be_joined(self, api, member, member2, make_channel):
        channel = make_channel(kind=ChannelKind.PRIVATE, admins=[member2.user])
        assert api.post(member, f"channels/{channel.id}/join/").status_code == 404

    def test_a_guest_cant_join_a_public_channel(self, api, guest, make_channel):
        channel = make_channel()
        assert api.post(guest, f"channels/{channel.id}/join/").status_code == 404

    def test_listing_members(self, api, member, member2, make_channel):
        channel = make_channel(admins=[member.user], members=[member2.user])
        res = api.get(member2, f"channels/{channel.id}/members/")
        assert res.status_code == 200
        assert {(row["user"], row["role"]) for row in res.data} == {
            (member.user.id, ChannelMemberRole.ADMIN),
            (member2.user.id, ChannelMemberRole.MEMBER),
        }

    def test_adding_members(self, api, member, member2, guest, outsider, make_channel):
        channel = make_channel(members=[member.user])
        res = api.post(member, f"channels/{channel.id}/members/", {"member_ids": [str(member2.user.id)]})
        assert res.status_code == 201 and [row["user"] for row in res.data] == [member2.user.id]
        # Already in: skipped.
        again = api.post(member, f"channels/{channel.id}/members/", {"member_ids": [str(member2.user.id)]})
        assert again.status_code == 200 and again.data == []
        # Someone from another workspace can't be added.
        res = api.post(member, f"channels/{channel.id}/members/", {"member_ids": [str(outsider.user.id)]})
        assert res.status_code == 400
        # Only someone in the channel adds people.
        res = api.post(guest, f"channels/{channel.id}/members/", {"member_ids": [str(guest.user.id)]})
        assert res.status_code == 404
        assert not ChannelMember.objects.filter(channel=channel, user__in=[outsider.user, guest.user]).exists()

    def test_removing_and_promoting_needs_an_admin(self, api, member, member2, make_channel):
        channel = make_channel(admins=[member.user], members=[member2.user])
        assert api.delete(member2, f"channels/{channel.id}/members/{member.user.id}/").status_code == 403
        res = api.patch(member, f"channels/{channel.id}/members/{member2.user.id}/", {"role": "admin"})
        assert res.status_code == 200 and res.data["role"] == ChannelMemberRole.ADMIN
        assert api.delete(member2, f"channels/{channel.id}/members/{member.user.id}/").status_code == 204
        assert list(ChannelMember.objects.filter(channel=channel).values_list("user", flat=True)) == [member2.user.id]

    def test_a_private_channels_last_admin_cant_leave_others_behind(self, api, member, member2, make_channel):
        channel = make_channel(kind=ChannelKind.PRIVATE, admins=[member.user], members=[member2.user])
        assert api.post(member, f"channels/{channel.id}/leave/").status_code == 409


# ── DMs ────────────────────────────────────────────────────────────────────────


@pytest.mark.contract
class TestDirectMessages:
    def test_opening_a_dm_twice_gives_the_same_one(self, api, member, member2):
        res = api.post(member, "dms/", {"member_ids": [str(member2.user.id)]})
        assert res.status_code == 201 and res.data["kind"] == "dm"
        again = api.post(member2, "dms/", {"member_ids": [str(member.user.id)]})
        assert again.status_code == 200 and again.data["id"] == res.data["id"]

    def test_a_guest_needs_a_grant(self, api, guest, member, workspace):
        assert api.post(guest, "dms/", {"member_ids": [str(member.user.id)]}).status_code == 403
        ChatGuestPermission.objects.create(workspace=workspace, user=guest.user, can_open_dms=True)
        assert api.post(guest, "dms/", {"member_ids": [str(member.user.id)]}).status_code == 201

    def test_only_workspace_members(self, api, member, outsider):
        res = api.post(member, "dms/", {"member_ids": [str(outsider.user.id)]})
        assert res.status_code == 400
        assert res.data == {"error": "Every member of a direct message must be an active member of the workspace."}
        assert api.post(member, "dms/", {"member_ids": [str(member.user.id)]}).status_code == 400
        assert api.post(member, "dms/", {"member_ids": []}).status_code == 400

    def test_a_dm_cant_be_left_or_given_members(self, api, member, member2, guest, workspace):
        dm, _ = Channel.objects.get_or_create_dm(workspace, member.user, member2.user)
        assert api.post(member, f"channels/{dm.id}/leave/").status_code == 409
        res = api.post(member, f"channels/{dm.id}/members/", {"member_ids": [str(guest.user.id)]})
        assert res.status_code == 409


# ── messages ───────────────────────────────────────────────────────────────────


@pytest.mark.contract
class TestMessages:
    def test_sending_is_sanitised_like_the_web_app(self, api, member, make_channel):
        channel = make_channel(members=[member.user])
        res = api.post(
            member, f"channels/{channel.id}/messages/", {"body_html": '<p onclick="x()">hi<script>bad()</script></p>'}
        )
        assert res.status_code == 201, res.content
        assert res.data["body_html"] == "<p>hi</p>"
        assert res.data["sender"] == member.user.id and res.data["parent"] is None
        assert Message.objects.get(pk=res.data["id"]).body_html == "<p>hi</p>"

    def test_validation(self, api, member, make_channel):
        channel = make_channel(members=[member.user])
        messages = f"channels/{channel.id}/messages/"
        assert api.post(member, messages, {"body_html": "<p> </p>"}).status_code == 400
        assert api.post(member, messages, {"body_html": "<p>x</p>", "body_json": []}).status_code == 400
        assert api.post(member, messages, {"body_html": "x" * 40_001}).status_code == 400
        assert not Message.objects.exists()

    def test_who_may_send(self, api, member, member2, guest, make_channel):
        public = make_channel(members=[member2.user])
        private = make_channel(kind=ChannelKind.PRIVATE, members=[member2.user])
        guests = make_channel(members=[guest.user])
        res = api.post(member, f"channels/{public.id}/messages/", BODY)
        assert res.status_code == 403 and res.data == {"error": "Join the channel first."}
        assert api.post(member, f"channels/{private.id}/messages/", BODY).status_code == 404
        assert api.post(guest, f"channels/{public.id}/messages/", BODY).status_code == 404
        assert api.post(guest, f"channels/{guests.id}/messages/", BODY).status_code == 201

    def test_threads(self, api, member, make_channel, send):
        channel = make_channel(members=[member.user])
        other = make_channel(members=[member.user])
        parent = send(channel, member.user)
        messages = f"channels/{channel.id}/messages/"
        reply = api.post(member, messages, {**BODY, "parent_id": str(parent.id)})
        assert reply.status_code == 201 and reply.data["parent"] == parent.id
        # One level deep, and in the same channel.
        assert api.post(member, messages, {**BODY, "parent_id": reply.data["id"]}).status_code == 400
        assert (
            api.post(member, f"channels/{other.id}/messages/", {**BODY, "parent_id": str(parent.id)}).status_code == 400
        )

        listed = api.get(member, messages)
        assert [str(row["id"]) for row in listed.data["results"]] == [str(parent.id)]
        assert listed.data["results"][0]["reply_count"] == 1
        replies = api.get(member, f"{messages}{parent.id}/replies/")
        assert replies.status_code == 200 and [row["id"] for row in replies.data["results"]] == [reply.data["id"]]
        assert api.get(member, f"{messages}{reply.data['id']}/replies/").status_code == 404

    def test_paging_with_cursors(self, api, member, make_channel, send):
        channel = make_channel(members=[member.user])
        sent = in_order([send(channel, member.user, text=str(n)) for n in range(5)])
        messages = f"channels/{channel.id}/messages/"

        newest = api.get(member, messages, {"limit": 2})
        assert [str(row["id"]) for row in newest.data["results"]] == [str(m.id) for m in sent[3:]]
        assert newest.data["has_more"] is True
        older = api.get(member, messages, {"limit": 2, "before": str(sent[3].id)})
        assert [str(row["id"]) for row in older.data["results"]] == [str(m.id) for m in sent[1:3]]
        newer = api.get(member, messages, {"after": str(sent[2].id)})
        assert [str(row["id"]) for row in newer.data["results"]] == [str(m.id) for m in sent[3:]]
        assert newer.data["has_more"] is False
        assert api.get(member, messages, {"limit": 0}).status_code == 400
        assert api.get(member, messages, {"before": "x"}).status_code == 400
        assert api.get(member, messages, {"before": str(sent[0].id), "after": str(sent[1].id)}).status_code == 400

    def test_a_public_channel_is_readable_without_joining(self, api, member, member2, make_channel, send):
        channel = make_channel(members=[member2.user])
        message = send(channel, member2.user)
        res = api.get(member, f"channels/{channel.id}/messages/{message.id}/")
        assert res.status_code == 200 and res.data["body_html"] == "<p>hi</p>"
        assert api.get(member, f"channels/{channel.id}/messages/{uuid4()}/").status_code == 404

    def test_editing_your_own(self, api, member, member2, make_channel, send):
        channel = make_channel(admins=[member2.user], members=[member.user])
        mine, theirs = send(channel, member.user), send(channel, member2.user)
        path = f"channels/{channel.id}/messages/"
        res = api.patch(member, f"{path}{mine.id}/", {"body_html": "<p>edited</p>"})
        assert res.status_code == 200 and res.data["body_html"] == "<p>edited</p>" and res.data["edited_at"]
        # Not someone else's, even as the channel admin.
        res = api.patch(member2, f"{path}{mine.id}/", {"body_html": "<p>no</p>"})
        assert res.status_code == 403 and res.data == {"error": "Only the sender can edit a message."}
        assert api.patch(member, f"{path}{theirs.id}/", {"body_html": "<p>no</p>"}).status_code == 403
        mine.refresh_from_db()
        assert mine.body_html == "<p>edited</p>"

    def test_removing(self, api, admin, member, member2, make_channel, send, workspace):
        channel = make_channel(members=[member.user, member2.user])
        mine, theirs, another = send(channel, member.user), send(channel, member2.user), send(channel, member2.user)
        path = f"channels/{channel.id}/messages/"
        assert api.delete(member, f"{path}{theirs.id}/").status_code == 403
        assert api.delete(member, f"{path}{mine.id}/").status_code == 204
        # A workspace admin moderates without being in the channel.
        assert api.delete(admin, f"{path}{another.id}/").status_code == 204
        tombstone = api.get(member, f"{path}{mine.id}/").data
        assert tombstone["removed_at"] is not None and tombstone["body_html"] == ""
        # In a DM only the sender can, workspace admin or not.
        dm, _ = Channel.objects.get_or_create_dm(workspace, admin.user, member.user)
        their_dm = send(dm, member.user)
        assert api.delete(admin, f"channels/{dm.id}/messages/{their_dm.id}/").status_code == 403

    def test_mentions_reach_the_inbox(self, api, member, member2, make_channel):
        channel = make_channel(members=[member.user, member2.user])
        mention = (
            f'<mention-component entity_name="user_mention" entity_identifier="{member2.user.id}"></mention-component>'
        )
        res = api.post(member, f"channels/{channel.id}/messages/", {"body_html": f"<p>look {mention}</p>"})
        assert res.status_code == 201
        [entry] = Notification.objects.filter(receiver=member2.user, entity_name="chat_message")
        assert str(entry.entity_identifier) == str(res.data["id"]) and entry.triggered_by == member.user


@pytest.mark.contract
class TestReadCursor:
    def test_marking_read(self, api, member, member2, make_channel, send):
        channel = make_channel(members=[member.user, member2.user])
        first, second = in_order([send(channel, member2.user), send(channel, member2.user)])
        assert api.get(member, f"channels/{channel.id}/").data["unread_count"] == 2
        res = api.post(member, f"channels/{channel.id}/read/", {"message_id": str(first.id)})
        assert res.status_code == 200 and res.data["unread_count"] == 1
        api.post(member, f"channels/{channel.id}/read/", {"message_id": str(second.id)})
        # Never backwards.
        res = api.post(member, f"channels/{channel.id}/read/", {"message_id": str(first.id)})
        assert res.data["last_read_message_id"] == str(second.id) and res.data["unread_count"] == 0

    def test_refusals(self, api, member, member2, make_channel, send):
        channel = make_channel(members=[member2.user])
        parent = send(channel, member2.user)
        reply = send(channel, member2.user, parent=parent)
        assert api.post(member, f"channels/{channel.id}/read/", {"message_id": str(parent.id)}).status_code == 403
        res = api.post(member2, f"channels/{channel.id}/read/", {"message_id": str(reply.id)})
        assert res.status_code == 400


@pytest.mark.contract
class TestSearch:
    def test_finds_only_what_the_caller_may_read(self, api, member, member2, guest, make_channel, send):
        public = make_channel(members=[member2.user])
        private = make_channel(kind=ChannelKind.PRIVATE, members=[member2.user])
        visible = send(public, member2.user, text="deploy window tonight")
        send(private, member2.user, text="deploy secrets")

        res = api.get(member, "search/", {"q": "deploy"})
        assert res.status_code == 200
        assert [str(row["message"]["id"]) for row in res.data["results"]] == [str(visible.id)]
        assert str(res.data["results"][0]["channel"]["id"]) == str(public.id)
        assert len(api.get(member2, "search/", {"q": "deploy"}).data["results"]) == 2
        assert api.get(guest, "search/", {"q": "deploy"}).data["results"] == []
        assert api.get(member, "search/", {"q": "deploy", "channel": str(private.id)}).status_code == 404
        assert api.get(member, "search/").status_code == 400

    def test_a_workspace_admin_finds_nothing_from_dms_or_private_channels_they_are_not_in(
        self, api, admin, member, member2, make_channel, send, workspace
    ):
        private = make_channel(kind=ChannelKind.PRIVATE, members=[member.user, member2.user])
        dm, _ = Channel.objects.get_or_create_dm(workspace, member.user, member2.user)
        send(private, member.user, text="payroll numbers")
        send(dm, member.user, text="payroll gossip")
        res = api.get(admin, "search/", {"q": "payroll"})
        assert res.status_code == 200 and res.data["results"] == []
        for channel in (private, dm):
            assert api.get(admin, "search/", {"q": "payroll", "channel": str(channel.id)}).status_code == 404
            assert api.get(admin, f"channels/{channel.id}/messages/").status_code == 404
            assert str(channel.id) not in ids(api.get(admin, "channels/"))
        # The people in them do find them.
        assert len(api.get(member, "search/", {"q": "payroll"}).data["results"]) == 2


# ── the same answer both ways ─────────────────────────────────────────────────


@pytest.mark.contract
class TestParity:
    def test_a_message_sent_with_a_token_reads_the_same_in_the_web_app(
        self, pat, session, member, member2, make_channel
    ):
        channel = make_channel(members=[member.user, member2.user])
        sent = pat.post(member, f"channels/{channel.id}/messages/", {"body_html": "<p>from a script</p>"})
        assert sent.status_code == 201
        through_session = session.get(member2, f"channels/{channel.id}/messages/")
        through_token = pat.get(member2, f"channels/{channel.id}/messages/")
        assert through_session.data == through_token.data
        assert [row["id"] for row in through_session.data["results"]] == [sent.data["id"]]
        assert session.get(member2, f"channels/{channel.id}/").data["unread_count"] == 1

    def test_the_channel_list_is_the_same(self, pat, session, member, member2, make_channel, send):
        joined = make_channel(members=[member.user, member2.user])
        make_channel()
        make_channel(kind=ChannelKind.PRIVATE, members=[member.user])
        send(joined, member2.user)
        assert pat.get(member, "channels/").data == session.get(member, "channels/").data

    def test_search_is_the_same(self, pat, session, member, make_channel, send):
        channel = make_channel(members=[member.user])
        send(channel, member.user, text="quarterly invoices")
        assert (
            pat.get(member, "search/", {"q": "invoices"}).data == session.get(member, "search/", {"q": "invoices"}).data
        )


# ── bot members ────────────────────────────────────────────────────────────────


@pytest.mark.contract
class TestBotMembers:
    def test_a_bot_works_like_a_member(self, pat, session, bot, member, make_channel):
        res = bot.client.post(pat.url("channels/"), {"name": "bot-reports"}, format="json")
        assert res.status_code == 201
        channel_id = res.data["id"]
        added = bot.client.post(
            pat.url(f"channels/{channel_id}/members/"), {"member_ids": [str(member.user.id)]}, format="json"
        )
        assert added.status_code == 201
        sent = bot.client.post(
            pat.url(f"channels/{channel_id}/messages/"), {"body_html": "<p>Nightly report</p>"}, format="json"
        )
        assert sent.status_code == 201

        seen = session.get(member, f"channels/{channel_id}/messages/")
        assert [(row["id"], row["sender"]) for row in seen.data["results"]] == [(sent.data["id"], bot.user.id)]
        # And the other way: a person's reply reaches the bot.
        session.post(member, f"channels/{channel_id}/messages/", {**BODY, "parent_id": sent.data["id"]})
        replies = bot.client.get(pat.url(f"channels/{channel_id}/messages/{sent.data['id']}/replies/"))
        assert [row["sender"] for row in replies.data["results"]] == [member.user.id]

    def test_a_person_can_dm_a_bot_and_the_bot_answers(self, session, pat, bot, member):
        dm = session.post(member, "dms/", {"member_ids": [str(bot.user.id)]})
        assert dm.status_code == 201
        res = bot.client.post(pat.url(f"channels/{dm.data['id']}/messages/"), BODY, format="json")
        assert res.status_code == 201

    def test_a_bot_doesnt_see_private_channels_or_dms_it_isnt_in(
        self, pat, bot, member, member2, make_channel, workspace
    ):
        private = make_channel(kind=ChannelKind.PRIVATE, members=[member.user])
        dm, _ = Channel.objects.get_or_create_dm(workspace, member.user, member2.user)
        listed = {str(row["id"]) for row in bot.client.get(pat.url("channels/")).data}
        assert str(private.id) not in listed and str(dm.id) not in listed
        assert bot.client.get(pat.url(f"channels/{private.id}/messages/")).status_code == 404
        assert bot.client.get(pat.url(f"channels/{dm.id}/messages/")).status_code == 404

    def test_a_guest_bot_is_a_guest(self, pat, workspace, make_channel):
        member, token = create_bot(workspace, "Guest Bot", GUEST)
        client = APIClient()
        client.credentials(HTTP_X_API_KEY=token)
        public = make_channel()
        assert client.post(pat.url("channels/"), {"name": "x"}, format="json").status_code == 403
        assert client.get(pat.url(f"channels/{public.id}/")).status_code == 404

    def test_a_removed_bot_is_refused(self, pat, bot, workspace, make_channel):
        channel = make_channel(members=[bot.user])
        WorkspaceMember.objects.filter(workspace=workspace, member=bot.user).update(is_active=False)
        assert bot.client.post(pat.url(f"channels/{channel.id}/messages/"), BODY, format="json").status_code == 403


# ── rate limits ────────────────────────────────────────────────────────────────


def _limits(**overrides):
    return {name: "1000/minute" for name in _CHAT_RATE_LIMIT_DEFAULTS} | overrides


@pytest.mark.contract
class TestRateLimits:
    def test_sending_is_limited_the_same_way(self, api, member, make_channel, settings):
        settings.CHAT_RATE_LIMITS = _limits(send="2/minute")
        channel = make_channel(members=[member.user])
        path = f"channels/{channel.id}/messages/"
        assert api.post(member, path, BODY).status_code == 201
        assert api.post(member, path, BODY).status_code == 201
        refused = api.post(member, path, {"body_html": "<p>one too many</p>"})
        assert refused.status_code == 429
        assert 0 < int(refused["Retry-After"]) <= 60
        assert refused.data == {
            "error": "Too many requests. Wait a moment and try again.",
            "retry_after": int(refused["Retry-After"]),
        }
        assert not Message.objects.filter(body_html="<p>one too many</p>").exists()

    @pytest.mark.parametrize(
        ("limit", "method", "suffix", "body"),
        [
            ("channel", "post", "channels/", {"name": "c-{n}"}),
            ("search", "get", "search/", {"q": "deploy"}),
            ("read", "post", "channels/{channel}/read/", {"message_id": "{message}"}),
            ("edit", "patch", "channels/{channel}/messages/{message}/", {"body_html": "<p>e</p>"}),
        ],
    )
    def test_each_limit_applies_through_a_token(
        self, pat, member, make_channel, send, settings, limit, method, suffix, body
    ):
        settings.CHAT_RATE_LIMITS = _limits(**{limit: "1/minute"})
        channel = make_channel(members=[member.user])
        message = send(channel, member.user)
        fill = {"channel": channel.id, "message": message.id}
        statuses = []
        for n in range(2):
            data = {key: value.format(n=n, **fill) for key, value in body.items()}
            path = suffix.format(**fill)
            response = pat.get(member, path, data) if method == "get" else getattr(pat, method)(member, path, data)
            statuses.append(response.status_code)
        assert statuses[0] in (200, 201) and statuses[1] == 429

    def test_a_person_has_one_budget_whichever_way_they_come_in(self, pat, session, member, make_channel, settings):
        settings.CHAT_RATE_LIMITS = _limits(send="2/minute")
        channel = make_channel(members=[member.user])
        path = f"channels/{channel.id}/messages/"
        assert session.post(member, path, BODY).status_code == 201
        assert pat.post(member, path, BODY).status_code == 201
        assert session.post(member, path, BODY).status_code == 429
        assert pat.post(member, path, BODY).status_code == 429

    def test_the_tokens_own_limit_still_applies(self, pat, member, make_channel, monkeypatch):
        from plane.api.rate_limit import ApiKeyRateThrottle

        monkeypatch.setattr(ApiKeyRateThrottle, "rate", "2/minute")
        channel = make_channel(members=[member.user])
        statuses = [pat.get(member, f"channels/{channel.id}/messages/").status_code for _ in range(3)]
        assert statuses == [200, 200, 429]


# ── gateway events ─────────────────────────────────────────────────────────────


@pytest.fixture
def event(workspace):
    def build(type_, user, channel=None, message=None, parent=None, subject=None):
        expected = {"type": type_, "workspace_id": str(workspace.id), "actor_id": str(user.id)}
        for key, value in (
            ("channel_id", channel),
            ("message_id", message),
            ("parent_id", parent),
            ("user_id", subject),
        ):
            if value is not None:
                expected[key] = str(getattr(value, "pk", value))
        return expected

    return build


@pytest.mark.contract
@pytest.mark.django_db(transaction=True)
class TestEvents:
    """A write through the public API tells the chat gateway exactly what the same write through the web app does."""

    def test_messages(self, pat, member, make_channel, send, published, event):
        channel = make_channel(members=[member.user])
        parent = send(channel, member.user)
        published.clear()
        path = f"channels/{channel.id}/messages/"
        sent = pat.post(member, path, BODY)
        reply = pat.post(member, path, {**BODY, "parent_id": str(parent.id)})
        assert pat.patch(member, f"{path}{sent.data['id']}/", {"body_html": "<p>e</p>"}).status_code == 200
        assert pat.delete(member, f"{path}{sent.data['id']}/").status_code == 204
        assert published.events == [
            event("message.created", member.user, channel, message=sent.data["id"]),
            event("message.created", member.user, channel, message=reply.data["id"], parent=parent),
            event("message.updated", member.user, channel, message=sent.data["id"]),
            event("message.removed", member.user, channel, message=sent.data["id"]),
        ]

    def test_channels_and_membership(self, pat, member, member2, make_channel, published, event):
        created = pat.post(member, "channels/", {"name": "dev"})
        channel_id = created.data["id"]
        assert pat.patch(member, f"channels/{channel_id}/", {"name": "dev2"}).status_code == 200
        assert (
            pat.post(member, f"channels/{channel_id}/members/", {"member_ids": [str(member2.user.id)]}).status_code
            == 201
        )
        assert pat.post(member2, f"channels/{channel_id}/leave/").status_code == 204
        assert pat.post(member, f"channels/{channel_id}/archive/").status_code == 200
        assert published.events == [
            event("member.added", member.user, channel_id, subject=member.user),
            event("channel.created", member.user, channel_id),
            event("channel.updated", member.user, channel_id),
            event("member.added", member.user, channel_id, subject=member2.user),
            event("member.removed", member2.user, channel_id, subject=member2.user),
            event("channel.archived", member.user, channel_id),
        ]

    def test_joining_and_reading(self, pat, member, member2, make_channel, send, published, event):
        channel = make_channel(members=[member2.user])
        message = send(channel, member2.user)
        published.clear()
        assert pat.post(member, f"channels/{channel.id}/join/").status_code == 201
        joined = published.events
        assert joined == [event("member.added", member.user, channel, subject=member.user)]
        published.clear()
        assert pat.post(member2, f"channels/{channel.id}/read/", {"message_id": str(message.id)}).status_code == 200
        [read] = published.events
        assert read["type"] == "read.updated" and read["actor_id"] == str(member2.user.id)

    def test_refused_writes_publish_nothing(self, pat, member, member2, make_channel, send, published):
        channel = make_channel(members=[member.user])
        theirs = send(channel, member.user)
        published.clear()
        path = f"channels/{channel.id}/messages/"
        assert pat.post(member2, path, BODY).status_code == 403
        assert pat.patch(member2, f"{path}{theirs.id}/", BODY).status_code == 403
        assert pat.delete(member2, f"{path}{theirs.id}/").status_code == 403
        assert published.events == []


def test_every_public_route_is_a_web_app_route_too():
    """The public API adds no behaviour of its own: each of its routes is one the web app has, mounted twice."""
    from plane.chat import urls, urls_api

    session_routes = {str(pattern.pattern): pattern.callback.view_class for pattern in urls.urlpatterns}
    for pattern in urls_api.urlpatterns:
        route = str(pattern.pattern)
        assert route in session_routes, route
        public, web = pattern.callback.view_class, session_routes[route]
        # The same mixin under both: everything but the base class is shared.
        assert public.__mro__[1] is web.__mro__[1], route
        assert public.__name__ == web.__name__.replace("Endpoint", "APIEndpoint"), route
