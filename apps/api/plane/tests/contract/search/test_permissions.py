# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Who finds what: the permission matrix of every source, through both APIs.

Each row says which of the `world` texts a person finds when searching for "zebra". Anything not listed must not be
found, so a new leak shows up as an extra result.
"""

import pytest
from django.utils import timezone

from plane.chat.models import ChannelMember, Message
from plane.db.models import Issue, Page, Project, ProjectMember, ProjectPage
from plane.nexus.models.page import (
    COLLECTION_PRIVATE,
    COLLECTION_PUBLIC,
    Collection,
    CollectionMember,
    PageCollection,
)
from plane.search.indexing import index_entity
from plane.search.models import DocumentKind

from .conftest import found, reindex, search

pytestmark = pytest.mark.django_db

WORK_ITEMS = {
    # A comment is found as its work item, so the item on which a comment matched is what is listed.
    "admin": {"app_admin", "app_guest", "open_admin", "secret"},
    "member": {"app_admin", "app_guest"},
    "bot": {"app_admin", "app_guest"},
    # App hides other people's items from guests; Open lets guests see everything.
    "guest": {"app_guest", "open_admin"},
    "outsider": None,
}
PAGES = {
    # Private pages only for their owner, workspace admins included; the unlinked and archived pages for nobody.
    "admin": {"app_public", "app_private", "guest_own", "open_public", "secret_public"},
    "member": {"app_public", "member_private", "guest_own"},
    "bot": {"app_public", "guest_own"},
    "guest": {"guest_own", "open_public"},
    "outsider": None,
}
MESSAGES = {
    "admin": {"public", "private", "dm"},
    "member": {"public", "dm"},
    "bot": {"public"},
    # Guests see only the channels they were added to.
    "guest": set(),
    "outsider": None,
}


def _expected(world, who):
    if WORK_ITEMS[who] is None:
        return None
    return (
        {("work_item", str(world.items[key].id)) for key in WORK_ITEMS[who]}
        | {("page", str(world.pages[key].id)) for key in PAGES[who]}
        | {("message", str(world.messages[key].id)) for key in MESSAGES[who]}
    )


@pytest.mark.parametrize("who", ["admin", "member", "bot", "guest", "outsider"])
@pytest.mark.parametrize("api", ["app", "pat"])
def test_matrix(world, who, api):
    person = world.people[who]
    client = person.session if api == "app" else person.token
    response = search(client, world.workspace.slug, "zebra", api=api, limit=50)
    expected = _expected(world, who)
    if expected is None:
        # Not a member of the workspace: refused before anything is searched.
        assert response.status_code == 403
        return
    assert found(response) == expected


@pytest.mark.parametrize("who", ["admin", "member", "guest"])
def test_type_tabs_keep_the_matrix(world, who):
    person = world.people[who]
    for type_name, table, keys in (
        ("work_item", WORK_ITEMS, world.items),
        ("page", PAGES, world.pages),
        ("message", MESSAGES, world.messages),
    ):
        response = search(person.session, world.workspace.slug, "zebra", type=type_name, limit=50)
        assert found(response) == {(type_name, str(keys[key].id)) for key in table[who]}


def test_comments_follow_their_work_item(world):
    """A word only in a comment finds the work item for those who may see the item, and nobody else."""
    slug = world.workspace.slug
    hit = found(search(world.admin.session, slug, "commentonsecret"))
    assert hit == {("work_item", str(world.items["secret"].id))}
    assert found(search(world.member.session, slug, "commentonsecret")) == set()
    assert found(search(world.member.session, slug, "commentonadmin")) == {
        ("work_item", str(world.items["app_admin"].id))
    }
    # The guest cannot see the admin's item in App, so not its comment either.
    assert found(search(world.guest.session, slug, "commentonadmin")) == set()
    # A deleted comment is never found, not even by an admin.
    assert found(search(world.admin.session, slug, "deletedcomment")) == set()


def test_deleted_draft_and_triage_items_are_never_found(world):
    slug = world.workspace.slug
    for word in ("deleteditem", "triageitem"):
        assert found(search(world.admin.session, slug, word, include_archived="true")) == set()


def test_archived_only_when_asked(world):
    slug = world.workspace.slug
    item = ("work_item", str(world.items["archived"].id))
    page = ("page", str(world.pages["archived"].id))
    assert item not in found(search(world.member.session, slug, "archiveditem"))
    assert page not in found(search(world.member.session, slug, "archivedpage"))
    # (Typo-tolerant titles may bring in the other "Archived ..." one too: both may be shown when asked for.)
    assert item in found(search(world.member.session, slug, "archiveditem", include_archived="true"))
    assert page in found(search(world.member.session, slug, "archivedpage", include_archived="true"))
    results = search(world.member.session, slug, "archiveditem", include_archived="true").json()["results"]
    assert next(r for r in results if r["id"] == item[1])["work_item"]["archived"] is True


def test_access_is_checked_live_not_from_the_index(world):
    """Rows go stale between saves and their index update; what they show must not."""
    slug = world.workspace.slug
    member = world.member
    # Leaving the project (a bulk update, so no signal fires) hides its items and pages at once.
    ProjectMember.objects.filter(project=world.projects["app"], member=member.user).update(is_active=False)
    assert found(search(member.session, slug, "appadmin")) == set()
    assert found(search(member.session, slug, "apppublicpage")) == set()
    ProjectMember.objects.filter(project=world.projects["app"], member=member.user).update(is_active=True)
    # A page made private is gone for everyone but its owner, before it is indexed again.
    world.pages["app_public"].__class__.objects.filter(pk=world.pages["app_public"].pk).update(access=1)
    assert found(search(member.session, slug, "apppublicpage")) == set()
    assert found(search(world.admin.session, slug, "apppublicpage")) == {("page", str(world.pages["app_public"].id))}
    # An item deleted in bulk.
    world.items["app_admin"].__class__.all_objects.filter(pk=world.items["app_admin"].pk).update(
        deleted_at=timezone.now()
    )
    assert found(search(world.admin.session, slug, "appadmin")) == set()
    # An archived project hides everything in it.
    world.projects["open"].__class__.objects.filter(pk=world.projects["open"].pk).update(archived_at=timezone.now())
    assert found(search(world.guest.session, slug, "openadmin")) == set()
    assert found(search(world.guest.session, slug, "openpublicpage")) == set()


def test_guest_rule_follows_the_project_setting(world):
    slug = world.workspace.slug
    app = world.projects["app"]
    assert found(search(world.guest.session, slug, "appadmin")) == set()
    app.guest_view_all_features = True
    app.save()
    assert found(search(world.guest.session, slug, "appadmin")) == {("work_item", str(world.items["app_admin"].id))}
    assert ("page", str(world.pages["app_public"].id)) in found(search(world.guest.session, slug, "apppublicpage"))
    # Still never someone else's private page.
    assert found(search(world.guest.session, slug, "memberprivatepage")) == set()


def test_page_in_two_projects_is_reachable_through_either(world):
    slug = world.workspace.slug
    page = world.pages["secret_public"]
    assert found(search(world.member.session, slug, "secretpublicpage")) == set()
    ProjectPage.objects.create(project=world.projects["app"], page=page, workspace=world.workspace)
    response = search(world.member.session, slug, "secretpublicpage")
    assert found(response) == {("page", str(page.id))}
    # Its link opens it in the project the reader is in.
    assert response.json()["results"][0]["project"]["id"] == str(world.projects["app"].id)


def test_other_workspace_and_no_cross_workspace_rows(world):
    """Someone searching their own workspace never sees this one's rows, even with the same words."""
    outsider = world.outsider
    response = search(outsider.session, world.other_workspace.slug, "zebra")
    assert found(response) == set()
    # And cannot use another workspace's slug.
    assert search(outsider.token, world.workspace.slug, "zebra", api="pat").status_code == 403


def test_inactive_workspace_member_is_refused(world):
    from plane.db.models import WorkspaceMember

    WorkspaceMember.objects.filter(workspace=world.workspace, member=world.member.user).update(is_active=False)
    assert search(world.member.session, world.workspace.slug, "zebra").status_code == 403


def test_unauthenticated_is_refused(world):
    from rest_framework.test import APIClient

    assert search(APIClient(), world.workspace.slug, "zebra").status_code in (401, 403)
    assert search(APIClient(), world.workspace.slug, "zebra", api="pat").status_code in (401, 403)


def test_counts_follow_the_matrix(world):
    response = search(world.member.session, world.workspace.slug, "zebra", counts="true")
    assert response.json()["counts"] == {"work_item": 2, "page": 3, "message": 2}
    response = search(world.guest.session, world.workspace.slug, "zebra", counts="true")
    assert response.json()["counts"] == {"work_item": 2, "page": 2, "message": 0}


def test_reindexing_does_not_widen_access(world):
    reindex()
    response = search(world.guest.session, world.workspace.slug, "zebra", limit=50)
    assert found(response) == _expected(world, "guest")


def test_drafts_and_deleted_projects_are_hidden_before_any_reindex(world):
    """Turned into a draft, or its project deleted, in bulk (no signal, so the index still holds the rows)."""
    slug = world.workspace.slug
    Issue.all_objects.filter(pk=world.items["app_admin"].pk).update(is_draft=True)
    assert found(search(world.admin.session, slug, "appadmin", include_archived="true")) == set()
    Project.all_objects.filter(pk=world.projects["open"].pk).update(deleted_at=timezone.now())
    assert found(search(world.admin.session, slug, "openadmin", include_archived="true")) == set()
    assert found(search(world.admin.session, slug, "openpublicpage", include_archived="true")) == set()


def _child_page(world, key, name, text, parent, owner=None, **extra):
    page = Page.objects.create(
        name=name,
        description_html=f"<p>{text}</p>",
        workspace=world.workspace,
        owned_by=(owner or world.admin).user,
        parent=parent,
        **extra,
    )
    ProjectPage.objects.create(project=world.projects["app"], page=page, workspace=world.workspace)
    index_entity(DocumentKind.PAGE, page.id)
    world.pages[key] = page
    return page


def test_sub_pages_of_a_private_page_stay_with_their_parent(world):
    """A public page nested (at any depth) under the admin's private page is the admin's to show."""
    slug = world.workspace.slug
    private = world.pages["app_private"]
    child = _child_page(world, "child", "Child okapi", "okapi childpage", private)
    grandchild = _child_page(world, "grandchild", "Grandchild okapi", "okapi grandchildpage", child)
    # The member's own page under it is still theirs.
    own = _child_page(world, "own", "Own okapi", "okapi ownchildpage", private, owner=world.member)
    assert found(search(world.member.session, slug, "okapi")) == {("page", str(own.id))}
    assert search(world.member.session, slug, "okapi", counts="true").json()["counts"]["page"] == 1
    # The parent's owner sees the whole branch (the member's page in it is public).
    assert found(search(world.admin.session, slug, "okapi")) == {
        ("page", str(child.id)),
        ("page", str(grandchild.id)),
        ("page", str(own.id)),
    }
    # Under a public page, a public sub-page is found like any page.
    public_child = _child_page(world, "pchild", "Public child okapi", "okapi publicchild", world.pages["app_public"])
    assert ("page", str(public_child.id)) in found(search(world.member.session, slug, "publicchild"))


def _wiki_page(world, key, text, owner=None, collection=None, **extra):
    page = Page.objects.create(
        name=f"Wiki {key}",
        description_html=f"<p>{text}</p>",
        workspace=world.workspace,
        owned_by=(owner or world.admin).user,
        is_global=True,
        **extra,
    )
    if collection is not None:
        PageCollection.objects.create(workspace=world.workspace, collection=collection, page=page)
    index_entity(DocumentKind.PAGE, page.id)
    world.pages[key] = page
    return page


def test_workspace_pages_follow_the_wiki_rules(world):
    """Workspace pages (the API's wiki): members and admins, never guests; private ones for their owner; public ones
    in a private collection for the collection's owner and members only."""
    slug = world.workspace.slug
    hidden = Collection.objects.create(
        workspace=world.workspace, name="Board", owned_by=world.member.user, access=COLLECTION_PRIVATE
    )
    team = Collection.objects.create(
        workspace=world.workspace, name="Team", owned_by=world.admin.user, access=COLLECTION_PRIVATE
    )
    CollectionMember.objects.create(workspace=world.workspace, collection=team, member=world.bot.user)
    open_collection = Collection.objects.create(
        workspace=world.workspace, name="Open", owned_by=world.admin.user, access=COLLECTION_PUBLIC
    )
    public = _wiki_page(world, "w_public", "quokka wikipublic")
    private = _wiki_page(world, "w_private", "quokka wikiprivate", owner=world.member, access=Page.PRIVATE_ACCESS)
    board = _wiki_page(world, "w_board", "quokka wikiboard", owner=world.member, collection=hidden)
    in_team = _wiki_page(world, "w_team", "quokka wikiteam", collection=team)
    in_open = _wiki_page(world, "w_open", "quokka wikiopen", collection=open_collection)
    archived = _wiki_page(world, "w_archived", "quokka wikiarchived", archived_at=timezone.now().date())

    def pages(*items):
        return {("page", str(item.id)) for item in items}

    assert found(search(world.admin.session, slug, "quokka")) == pages(public, in_team, in_open)
    assert found(search(world.member.session, slug, "quokka")) == pages(public, private, board, in_open)
    assert found(search(world.bot.token, slug, "quokka", api="pat")) == pages(public, in_team, in_open)
    assert found(search(world.guest.session, slug, "quokka")) == set()
    assert ("page", str(archived.id)) in found(
        search(world.member.session, slug, "wikiarchived", include_archived="true")
    )
    assert search(world.member.session, slug, "quokka", counts="true").json()["counts"]["page"] == 4
    # Found, but there is no web page to open: no link, and no project.
    result = next(r for r in search(world.member.session, slug, "wikipublic").json()["results"])
    assert result["project"] is None and result["url"] is None
    # Leaving the collection hides the page again at once.
    CollectionMember.objects.filter(collection=team, member=world.bot.user).delete()
    assert found(search(world.bot.token, slug, "wikiteam", api="pat")) == set()


def test_removed_messages_and_left_channels(world):
    slug = world.workspace.slug
    world.messages["private"].remove()
    assert found(search(world.admin.session, slug, "privatemessage")) == set()
    # A public channel the member left is still readable by workspace members, as in Messages.
    ChannelMember.objects.filter(channel=world.channels["public"], user=world.member.user).delete()
    assert found(search(world.member.session, slug, "publicmessage")) == {("message", str(world.messages["public"].id))}
    private = world.channels["private"]
    ChannelMember.objects.create(channel=private, user=world.member.user)
    Message.objects.create(
        workspace=world.workspace, channel=private, sender=world.admin.user, body_html="<p>leadsonly</p>"
    )
    assert len(found(search(world.member.session, slug, "leadsonly"))) == 1
    # Leaving a private channel: its messages are gone from search at once.
    ChannelMember.objects.filter(channel=private, user=world.member.user).delete()
    assert found(search(world.member.session, slug, "leadsonly")) == set()


def test_a_channel_linked_to_a_secret_project_does_not_name_it(world):
    """Messages give a channel's readers only its project's ID; search must not add the name and identifier."""
    slug = world.workspace.slug
    channel = world.channels["public"]
    channel.project = world.projects["secret"]
    channel.save()
    result = search(world.member.session, slug, "publicmessage").json()["results"][0]
    assert result["type"] == "message" and result["project"] is None
    assert "SEC" not in str(result) and "Secret" not in str(result)
    # Its members see where it belongs.
    result = search(world.admin.session, slug, "publicmessage").json()["results"][0]
    assert result["project"]["identifier"] == "SEC"


def test_an_identifier_finds_only_items_the_reader_may_see(world):
    slug = world.workspace.slug
    secret = world.items["secret"]
    key = f"SEC-{secret.sequence_id}"
    assert ("work_item", str(secret.id)) in found(search(world.admin.session, slug, key))
    assert found(search(world.member.session, slug, key)) == set()
    assert search(world.member.session, slug, key, counts="true").json()["counts"]["work_item"] == 0
