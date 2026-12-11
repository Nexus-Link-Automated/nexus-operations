# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Ranking, matching, snippets, filters and paging."""

from datetime import timedelta

import pytest
from django.utils import timezone

from plane.db.models import Issue, IssueComment, Page, ProjectPage
from plane.search.indexing import index_entity
from plane.search.models import DocumentKind, SearchDocument

from .conftest import found, search

pytestmark = pytest.mark.django_db


def _item(world, name, description="", project="app", state="todo", **extra):
    issue = Issue.objects.create(
        name=name,
        description_html=f"<p>{description}</p>",
        project=world.projects[project],
        workspace=world.workspace,
        state=world.states[project][state],
        **extra,
    )
    index_entity(DocumentKind.WORK_ITEM, issue.id)
    return issue


def _ids(response):
    assert response.status_code == 200, response.content
    return [result["id"] for result in response.json()["results"]]


def test_title_match_ranks_above_body_match(world):
    body = _item(world, "Unrelated thing", "the kangaroo is mentioned only here, kangaroo")
    title = _item(world, "Kangaroo importer", "nothing else")
    assert _ids(search(world.admin.session, world.workspace.slug, "kangaroo"))[:2] == [str(title.id), str(body.id)]


def test_identifier_finds_the_item_first(world):
    target = world.items["app_guest"]
    response = search(world.admin.session, world.workspace.slug, f"app-{target.sequence_id}")
    assert _ids(response)[0] == str(target.id)
    # Not for someone who may not see it.
    secret = world.items["secret"]
    assert str(secret.id) not in _ids(search(world.member.session, world.workspace.slug, f"SEC-{secret.sequence_id}"))


def test_stemming_prefix_and_phrase(world):
    failing = _item(world, "Payments", "the nightly deployment kept failing on Tuesdays")
    slug = world.workspace.slug
    # Stemmed: "fails" finds "failing".
    assert str(failing.id) in _ids(search(world.admin.session, slug, "fails"))
    # A prefix of the last word, while typing.
    assert str(failing.id) in _ids(search(world.admin.session, slug, "deploym"))
    # A phrase in quotes, and a word left out.
    assert str(failing.id) in _ids(search(world.admin.session, slug, '"kept failing"'))
    assert str(failing.id) not in _ids(search(world.admin.session, slug, "deployment -tuesdays"))


def test_typo_in_a_title_still_finds_it(world):
    item = _item(world, "Reconciliation report export", "")
    assert str(item.id) in _ids(search(world.admin.session, world.workspace.slug, "reconcilation"))


def test_typo_matching_is_off_without_pg_trgm(world):
    from unittest import mock

    item = _item(world, "Reconciliation report export", "")
    with mock.patch("plane.search.config.has_trigrams", return_value=False):
        assert str(item.id) not in _ids(search(world.admin.session, world.workspace.slug, "reconcilation"))
        # Full text still works.
        assert str(item.id) in _ids(search(world.admin.session, world.workspace.slug, "reconciliation"))


def test_a_work_item_is_one_result_however_often_it_matches(world):
    issue = _item(world, "Okapi sync", "okapi in the description")
    for text in ("okapi in a comment", "another okapi comment"):
        comment = IssueComment.objects.create(
            issue=issue, project=issue.project, workspace=world.workspace, comment_html=f"<p>{text}</p>"
        )
        index_entity(DocumentKind.COMMENT, comment.id)
    response = search(world.admin.session, world.workspace.slug, "okapi")
    assert _ids(response) == [str(issue.id)]
    result = response.json()["results"][0]
    assert result["matched_in"] == "title"
    assert result["url"] == f"/{world.workspace.slug}/browse/APP-{issue.sequence_id}/"
    assert result["work_item"]["identifier"] == f"APP-{issue.sequence_id}"
    assert result["work_item"]["state"]["name"] == "Todo"


def test_comment_match_says_so(world):
    response = search(world.admin.session, world.workspace.slug, "commentonadmin")
    result = response.json()["results"][0]
    assert result["matched_in"] == "comment"
    assert result["work_item"]["comment_id"] == str(world.comments["on_app_admin"].id)
    assert {"text": "commentonadmin", "match": True} in result["snippet"]


def test_snippets_are_plain_text_segments(world):
    item = _item(world, "Markup", "before <b>bold</b> & <script>alert(1)</script> the walrus appears after")
    result = search(world.admin.session, world.workspace.slug, "walrus").json()["results"]
    result = next(r for r in result if r["id"] == str(item.id))
    matches = [segment["text"] for segment in result["snippet"] if segment["match"]]
    assert matches == ["walrus"]
    text = "".join(segment["text"] for segment in result["snippet"])
    # The stored text is already stripped of tags; nothing is turned into markup on the way out.
    assert "<b>" not in text and "walrus appears after" in text
    assert result["title_highlight"] == [{"text": "Markup", "match": False}]


def test_title_highlight(world):
    result = search(world.admin.session, world.workspace.slug, "runbook").json()["results"][0]
    assert result["type"] == "page"
    assert {"text": "runbook", "match": True} in [
        {"text": s["text"].lower(), "match": s["match"]} for s in result["title_highlight"]
    ]
    assert (
        result["url"]
        == f"/{world.workspace.slug}/projects/{world.projects['app'].id}/pages/{world.pages['app_public'].id}"
    )


def test_message_result_shape(world):
    response = search(world.member.session, world.workspace.slug, "publicmessage")
    result = response.json()["results"][0]
    message = world.messages["public"]
    assert result["type"] == "message"
    assert result["url"] == f"/{world.workspace.slug}/messages/{message.channel_id}?message={message.id}"
    assert result["message"]["channel_name"] == "general"
    assert {"text": "publicmessage", "match": True} in result["snippet"]


def test_filters(world):
    slug = world.workspace.slug
    admin = world.admin.session
    done = _item(world, "Done zebra", "", state="done")
    # Project: items of that project, pages linked to it, messages of channels linked to it.
    in_open = found(search(admin, slug, "zebra", project=str(world.projects["open"].id), limit=50))
    assert in_open == {("work_item", str(world.items["open_admin"].id)), ("page", str(world.pages["open_public"].id))}
    channel = world.channels["public"]
    channel.project = world.projects["open"]
    channel.save()
    in_open = found(search(admin, slug, "zebra", project=str(world.projects["open"].id), limit=50))
    assert ("message", str(world.messages["public"].id)) in in_open
    # State and state group: work items only.
    by_state = found(search(admin, slug, "zebra", state=str(world.states["app"]["done"].id)))
    assert by_state == {("work_item", str(done.id))}
    by_group = found(search(admin, slug, "zebra", state_group="completed"))
    assert by_group == {("work_item", str(done.id))}
    # Types, several at once.
    both = found(search(admin, slug, "zebra", type="page,message", limit=50))
    assert {kind for kind, _ in both} == {"page", "message"}
    # Dates: last update for documents, sent time for messages.
    SearchDocument.objects.filter(issue=done).update(source_updated_at=timezone.now() - timedelta(days=30))
    recent = found(
        search(admin, slug, "zebra", since=(timezone.now() - timedelta(days=1)).date().isoformat(), limit=50)
    )
    assert ("work_item", str(done.id)) not in recent
    old = found(search(admin, slug, "zebra", until=(timezone.now() - timedelta(days=7)).isoformat(), limit=50))
    assert old == {("work_item", str(done.id))}


@pytest.mark.parametrize(
    "params, field",
    [
        ({"q": "z"}, "q"),
        ({"q": "x" * 201}, "q"),
        ({"q": "zebra", "type": "issue"}, "type"),
        ({"q": "zebra", "project": "nope"}, "project"),
        ({"q": "zebra", "state": "nope"}, "state"),
        ({"q": "zebra", "state_group": "triage"}, "state_group"),
        ({"q": "zebra", "since": "yesterday"}, "since"),
        ({"q": "zebra", "since": "2026-02-02", "until": "2026-01-01"}, "until"),
        ({"q": "zebra", "limit": "0"}, "limit"),
        ({"q": "zebra", "limit": "51"}, "limit"),
        ({"q": "zebra", "cursor": "-1"}, "cursor"),
        ({"q": "zebra", "cursor": "501"}, "cursor"),
    ],
)
def test_validation(world, params, field):
    q = params.pop("q")
    response = search(world.admin.session, world.workspace.slug, q, **params)
    assert response.status_code == 400
    assert field in response.json()["errors"]


def test_punctuation_only_finds_nothing(world):
    response = search(world.admin.session, world.workspace.slug, "!!")
    assert response.status_code == 200
    assert response.json()["results"] == []


def test_paging_covers_every_result_once(world):
    made = {str(_item(world, f"Narwhal {n}", "narwhal").id) for n in range(7)}
    seen, cursor = [], None
    for _ in range(5):
        params = {"limit": 3}
        if cursor:
            params["cursor"] = cursor
        body = search(world.admin.session, world.workspace.slug, "narwhal", **params).json()
        seen += [result["id"] for result in body["results"]]
        cursor = body["next_cursor"]
        if not body["has_more"]:
            assert cursor is None
            break
    assert len(seen) == len(set(seen)) == 7
    assert set(seen) == made


def test_ties_go_to_the_most_recently_updated(world):
    older = _item(world, "Walrus one", "")
    newer = _item(world, "Walrus two", "")
    SearchDocument.objects.filter(issue=older).update(source_updated_at=timezone.now() - timedelta(days=3))
    ids = _ids(search(world.admin.session, world.workspace.slug, "walrus"))
    assert ids.index(str(newer.id)) < ids.index(str(older.id))


def test_responses_are_not_cached(world):
    response = search(world.admin.session, world.workspace.slug, "zebra")
    assert "no-store" in response["Cache-Control"]


def test_page_without_an_accessible_project_link_is_hidden(world):
    page = Page.objects.create(name="Lonely zebra", workspace=world.workspace, owned_by=world.admin.user)
    index_entity(DocumentKind.PAGE, page.id)
    assert ("page", str(page.id)) not in found(search(world.admin.session, world.workspace.slug, "lonely"))
    ProjectPage.objects.create(project=world.projects["app"], page=page, workspace=world.workspace)
    assert ("page", str(page.id)) in found(search(world.admin.session, world.workspace.slug, "lonely"))


def test_status_endpoint(world):
    for client, prefix in ((world.member.session, "/api"), (world.member.token, "/api/v1")):
        response = client.get(f"{prefix}/workspaces/{world.workspace.slug}/workspace-search/status/")
        assert response.status_code == 200
        body = response.json()
        assert body["mode"] == "fulltext"
        assert body["ask_enabled"] is False
        assert "God mode" in body["ask_disabled_reason"]
    assert (
        world.outsider.session.get(f"/api/workspaces/{world.workspace.slug}/workspace-search/status/").status_code
        == 403
    )


def test_search_rate_limit(world, settings):
    settings.SEARCH_RATE_LIMITS = {**settings.SEARCH_RATE_LIMITS, "search": "2/minute"}
    for _ in range(2):
        assert search(world.member.session, world.workspace.slug, "zebra").status_code == 200
    response = search(world.member.session, world.workspace.slug, "zebra")
    assert response.status_code == 429
    assert response.json()["code"] == "RATE_LIMITED"
    assert response["Retry-After"]
    # Per user: someone else is not held back.
    assert search(world.admin.session, world.workspace.slug, "zebra").status_code == 200


def test_snippets_show_the_live_text_never_words_taken_out(world, _isolated, django_capture_on_commit_callbacks):
    """Between a save and its index update the row still holds the old text: a result shows only what is there now,
    and is not found at all by words that were taken out."""
    slug = world.workspace.slug
    item = _item(world, "Credentials note", "the narwhal password is hunter2 for the narwhal staging box")
    item.description_html = "<p>the narwhal staging box password was rotated</p>"
    item.save()  # the index update is queued, not run (no broker here)
    assert found(search(world.admin.session, slug, "hunter2")) == set()
    with django_capture_on_commit_callbacks(execute=True):
        response = search(world.admin.session, slug, "narwhal")
    result = next(r for r in response.json()["results"] if r["id"] == str(item.id))
    text = "".join(segment["text"] for segment in result["snippet"])
    assert "hunter2" not in text and "rotated" in text
    # The stale row is queued to be written again.
    assert any(call.args[0] == (DocumentKind.WORK_ITEM, str(item.id)) for call in _isolated.call_args_list)


def test_renamed_title_and_edited_comment_show_their_live_text(world):
    slug = world.workspace.slug
    item = _item(world, "Pelican rollout secretcodename", "pelican body")
    Issue.objects.filter(pk=item.pk).update(name="Pelican rollout")
    assert found(search(world.admin.session, slug, "secretcodename")) == set()
    result = next(r for r in search(world.admin.session, slug, "pelican").json()["results"] if r["id"] == str(item.id))
    assert "secretcodename" not in "".join(s["text"] for s in result["title_highlight"])
    comment = world.comments["on_app_admin"]
    IssueComment.objects.filter(pk=comment.pk).update(comment_stripped="zebra edited away")
    assert found(search(world.admin.session, slug, "commentonadmin")) == set()
    page = world.pages["app_public"]
    Page.objects.filter(pk=page.pk).update(description_stripped="zebra rewritten")
    assert found(search(world.member.session, slug, "apppublicpage")) == set()
    result = next(r for r in search(world.member.session, slug, "zebra").json()["results"] if r["id"] == str(page.id))
    assert "apppublicpage" not in "".join(s["text"] for s in result["snippet"])
