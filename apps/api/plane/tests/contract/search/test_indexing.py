# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Keeping the index up to date: saves, deletes, the backfill, and God mode's settings and status."""

from io import StringIO
from unittest import mock

import pytest
from django.core.management import CommandError, call_command
from django.utils import timezone
from rest_framework.test import APIClient

from plane.db.models import Issue, IssueComment, Page, ProjectPage, User
from plane.license.models import Instance, InstanceAdmin, InstanceConfiguration
from plane.license.utils.encryption import decrypt_data
from plane.search import backfill
from plane.search.indexing import index_entity
from plane.search.models import BackfillStatus, DocumentKind, SearchBackfill, SearchDocument
from plane.search.tasks import index_search_entity, run_search_backfill

from .conftest import found, search

pytestmark = pytest.mark.django_db


def _doc(kind, entity_id):
    return SearchDocument.objects.filter(kind=kind, entity_id=entity_id).first()


def test_a_save_queues_one_debounced_update(world, _isolated, django_capture_on_commit_callbacks, settings):
    settings.SEARCH_INDEX_DEBOUNCE_SECONDS = 7
    issue = world.items["app_admin"]
    with django_capture_on_commit_callbacks(execute=True):
        issue.name = "Renamed once"
        issue.save()
        issue.name = "Renamed twice"
        issue.save()
    # Two saves, one queued run, after the debounce.
    assert _isolated.call_count == 1
    args, kwargs = _isolated.call_args
    assert args[0] == (DocumentKind.WORK_ITEM, str(issue.id))
    assert kwargs["countdown"] == 7
    # The run clears the flag first, so the next save queues again.
    index_search_entity(DocumentKind.WORK_ITEM, str(issue.id))
    with django_capture_on_commit_callbacks(execute=True):
        issue.save()
    assert _isolated.call_count == 2


def test_nothing_is_queued_when_the_transaction_rolls_back(world, _isolated, django_capture_on_commit_callbacks):
    with django_capture_on_commit_callbacks(execute=False) as callbacks:
        world.items["app_admin"].save()
    assert _isolated.call_count == 0 and len(callbacks) == 1


def test_comment_and_page_saves_are_queued(world, _isolated, django_capture_on_commit_callbacks):
    with django_capture_on_commit_callbacks(execute=True):
        world.comments["on_app_admin"].save()
        world.pages["app_public"].save()
    kinds = {call.args[0][0] for call in _isolated.call_args_list}
    assert kinds == {DocumentKind.COMMENT, DocumentKind.PAGE}


def test_a_broker_failure_never_fails_the_save(world, _isolated, django_capture_on_commit_callbacks):
    _isolated.side_effect = ConnectionError("broker down")
    with django_capture_on_commit_callbacks(execute=True):
        world.items["app_admin"].save()  # no exception


def test_the_task_writes_the_new_text(world):
    issue = world.items["app_admin"]
    issue.name = "Flamingo dashboard"
    issue.description_html = "<p>now about flamingos</p>"
    issue.save()
    assert found(search(world.member.session, world.workspace.slug, "flamingo")) == set()
    assert index_search_entity(DocumentKind.WORK_ITEM, str(issue.id)) == {"indexed": 1, "unchanged": 0, "removed": 0}
    assert found(search(world.member.session, world.workspace.slug, "flamingo")) == {("work_item", str(issue.id))}
    # The old words are gone.
    assert found(search(world.member.session, world.workspace.slug, "appadmin")) == set()


def test_unchanged_text_is_skipped(world):
    issue = world.items["app_admin"]
    before = _doc(DocumentKind.WORK_ITEM, issue.id)
    before_vector = before.search_vector
    issue.priority = "high"
    issue.save()
    assert index_entity(DocumentKind.WORK_ITEM, issue.id) == {"indexed": 0, "unchanged": 1, "removed": 0}
    after = _doc(DocumentKind.WORK_ITEM, issue.id)
    assert after.content_hash == before.content_hash and after.search_vector == before_vector
    # A rebuild rewrites it anyway.
    assert index_entity(DocumentKind.WORK_ITEM, issue.id, force=True)["indexed"] == 1


def test_moving_an_item_to_another_project_updates_its_row(world):
    issue = world.items["app_admin"]
    Issue.all_objects.filter(pk=issue.pk).update(project=world.projects["secret"])
    index_entity(DocumentKind.WORK_ITEM, issue.id)
    assert _doc(DocumentKind.WORK_ITEM, issue.id).project_id == world.projects["secret"].id


def test_soft_deletes_remove_rows(world):
    issue = world.items["app_admin"]
    issue.delete()  # soft
    index_entity(DocumentKind.WORK_ITEM, issue.id)
    assert _doc(DocumentKind.WORK_ITEM, issue.id) is None
    # Its comments go with it.
    assert _doc(DocumentKind.COMMENT, world.comments["on_app_admin"].id) is None
    comment = world.comments["on_secret"]
    comment.delete()
    index_entity(DocumentKind.COMMENT, comment.id)
    assert _doc(DocumentKind.COMMENT, comment.id) is None
    page = world.pages["app_public"]
    page.delete()
    index_entity(DocumentKind.PAGE, page.id)
    assert _doc(DocumentKind.PAGE, page.id) is None


def test_hard_deletes_remove_rows(world):
    issue = world.items["secret"]
    comment = world.comments["on_secret"]
    issue.delete(soft=False)
    assert _doc(DocumentKind.WORK_ITEM, issue.id) is None
    assert _doc(DocumentKind.COMMENT, comment.id) is None
    # A row for an entity that no longer exists at all is removed by its task too.
    assert index_entity(DocumentKind.PAGE, "00000000-0000-0000-0000-000000000000")["removed"] == 0


def test_archiving_keeps_the_row_and_flags_it(world):
    issue = world.items["app_admin"]
    issue.archived_at = timezone.now().date()
    issue.save()
    index_entity(DocumentKind.WORK_ITEM, issue.id)
    assert _doc(DocumentKind.WORK_ITEM, issue.id) is not None
    assert found(search(world.admin.session, world.workspace.slug, "appadmin")) == set()
    result = search(world.admin.session, world.workspace.slug, "appadmin", include_archived="true").json()["results"]
    assert result[0]["work_item"]["archived"] is True


def test_unknown_kind_is_refused():
    with pytest.raises(ValueError):
        index_entity("cycle", "00000000-0000-0000-0000-000000000000")


def test_long_text_is_cut(world):
    issue = world.items["app_admin"]
    Issue.all_objects.filter(pk=issue.pk).update(description_stripped="gnu " + "word " * 40_000 + "tailword")
    index_entity(DocumentKind.WORK_ITEM, issue.id)
    doc = _doc(DocumentKind.WORK_ITEM, issue.id)
    assert len(doc.body) == 100_000
    assert found(search(world.admin.session, world.workspace.slug, "gnu")) == {("work_item", str(issue.id))}


# Backfill -----------------------------------------------------------------------------------------------------


def test_backfill_command_indexes_everything(world, settings):
    settings.SEARCH_BACKFILL_BATCH_SIZE = 3
    SearchDocument.objects.all().delete()
    out = StringIO()
    call_command("search_backfill", stdout=out)
    assert "done" in out.getvalue()
    run = SearchBackfill.objects.first()
    assert run.status == BackfillStatus.DONE
    live_items = Issue.all_objects.filter(deleted_at__isnull=True, is_draft=False).count()
    assert SearchDocument.objects.filter(kind=DocumentKind.WORK_ITEM).count() == live_items
    assert SearchDocument.objects.filter(kind=DocumentKind.COMMENT).count() == IssueComment.objects.count()
    assert SearchDocument.objects.filter(kind=DocumentKind.PAGE).count() == Page.objects.count()
    assert run.progress[DocumentKind.WORK_ITEM]["done"] == Issue.all_objects.count()
    assert found(search(world.member.session, world.workspace.slug, "zebra", type="work_item")) == {
        ("work_item", str(world.items["app_admin"].id)),
        ("work_item", str(world.items["app_guest"].id)),
    }
    out = StringIO()
    call_command("search_backfill", "--status", stdout=out)
    assert "done" in out.getvalue()


def test_backfill_one_workspace_and_rebuild(world):
    SearchDocument.objects.all().delete()
    call_command("search_backfill", "--workspace", world.other_workspace.slug, stdout=StringIO())
    assert SearchDocument.objects.count() == 0
    call_command("search_backfill", "--workspace", world.workspace.slug, stdout=StringIO())
    count = SearchDocument.objects.count()
    assert count > 0
    call_command("search_backfill", "--rebuild", stdout=StringIO())
    assert SearchDocument.objects.count() == count
    with pytest.raises(CommandError):
        call_command("search_backfill", "--workspace", "nope", stdout=StringIO())


def test_backfill_removes_rows_of_deleted_entities(world):
    issue = world.items["app_guest"]
    Issue.all_objects.filter(pk=issue.pk).update(deleted_at=timezone.now())
    call_command("search_backfill", stdout=StringIO())
    assert _doc(DocumentKind.WORK_ITEM, issue.id) is None


def test_backfill_task_chains_until_done(world, settings):
    settings.SEARCH_BACKFILL_BATCH_SIZE = 2
    settings.SEARCH_BACKFILL_BATCHES_PER_TASK = 1
    SearchDocument.objects.all().delete()
    run, created = backfill.start()
    assert created
    with mock.patch.object(run_search_backfill, "delay") as again:
        run_search_backfill(str(run.id))
        assert again.call_count == 1
        steps = 1
        while again.call_count == steps and steps < 50:
            run_search_backfill(str(run.id))
            steps += 1
    run.refresh_from_db()
    assert run.status == BackfillStatus.DONE and steps > 3
    assert SearchDocument.objects.filter(kind=DocumentKind.PAGE).count() == Page.objects.count()


def test_only_one_backfill_at_a_time_and_stale_runs_are_taken_over(world):
    run, created = backfill.start()
    again, created_again = backfill.start()
    assert created and not created_again and again.id == run.id
    with pytest.raises(CommandError):
        call_command("search_backfill", stdout=StringIO())
    SearchBackfill.objects.filter(pk=run.pk).update(created_at=timezone.now() - timezone.timedelta(hours=1))
    newer, created = backfill.start()
    assert created and newer.id != run.id
    run.refresh_from_db()
    assert run.status == BackfillStatus.FAILED


def test_backfill_failure_is_recorded(world):
    run, _ = backfill.start()
    with mock.patch("plane.search.backfill.index_rows", side_effect=RuntimeError("disk full")):
        with pytest.raises(RuntimeError):
            backfill.step(run.id)
    run.refresh_from_db()
    assert run.status == BackfillStatus.FAILED and "disk full" in run.error


# God mode ------------------------------------------------------------------------------------------------------


@pytest.fixture
def instance_admin(db):
    instance = Instance.objects.first() or Instance.objects.create(
        instance_name="Test",
        instance_id="test-instance",
        current_version="1",
        latest_version="1",
        last_checked_at=timezone.now(),
    )
    user = User.objects.create(email="god@example.com", username="godmode")
    InstanceAdmin.objects.create(instance=instance, user=user, role=20)
    client = APIClient()
    client.force_authenticate(user=user)
    return client


def test_settings_need_an_instance_admin(world):
    for client in (world.admin.session, world.member.session, APIClient()):
        assert client.get("/api/instances/search/settings/").status_code in (401, 403)
        assert client.post("/api/instances/search/backfill/", {}, format="json").status_code in (401, 403)
        assert client.post("/api/instances/search/vectors/", {}, format="json").status_code in (401, 403)


def test_settings_round_trip_with_an_encrypted_key(world, instance_admin):
    response = instance_admin.patch(
        "/api/instances/search/settings/",
        {
            "enabled": True,
            "base_url": "https://embeddings.example.com/v1/",
            "model": "text-embedding-3-small",
            "api_key": "sk-secret-value",
            "dimensions": 256,
            "daily_token_limit": 5000,
        },
        format="json",
    )
    assert response.status_code == 200, response.content
    body = response.json()
    assert body["embeddings"] == {
        "enabled": True,
        "base_url": "https://embeddings.example.com/v1",
        "model": "text-embedding-3-small",
        "api_key": "********",
        "dimensions": 256,
        "daily_token_limit": 5000,
    }
    stored = InstanceConfiguration.objects.get(key="SEARCH_EMBEDDINGS_API_KEY")
    assert stored.is_encrypted and stored.value != "sk-secret-value"
    assert decrypt_data(stored.value) == "sk-secret-value"
    assert "sk-secret-value" not in response.content.decode()
    # The mask sent back keeps the key; "" removes it.
    instance_admin.patch("/api/instances/search/settings/", {"api_key": "********", "model": "m2"}, format="json")
    assert decrypt_data(InstanceConfiguration.objects.get(key="SEARCH_EMBEDDINGS_API_KEY").value) == "sk-secret-value"
    body = instance_admin.patch("/api/instances/search/settings/", {"api_key": ""}, format="json").json()
    assert body["embeddings"]["api_key"] == ""
    # Without pgvector in this database the status says so, and search stays full text.
    assert body["vectors"]["ready"] is False
    assert body["vectors"]["reason"] in ("extension_unavailable", "extension_not_installed")
    status = world.member.session.get(f"/api/workspaces/{world.workspace.slug}/workspace-search/status/").json()
    assert status["mode"] == "fulltext"


@pytest.mark.parametrize(
    "payload, field",
    [
        ({"base_url": "ftp://x.example.com"}, "base_url"),
        ({"base_url": "https://user:pw@x.example.com/v1"}, "base_url"),
        ({"base_url": "https://x.example.com/v1?key=1"}, "base_url"),
        ({"dimensions": 0}, "dimensions"),
        ({"dimensions": 5000}, "dimensions"),
        ({"daily_token_limit": -1}, "daily_token_limit"),
        ({"enabled": "maybe"}, "enabled"),
    ],
)
def test_settings_validation(world, instance_admin, payload, field):
    response = instance_admin.patch("/api/instances/search/settings/", payload, format="json")
    assert response.status_code == 400
    assert field in response.json()["errors"]


def test_turning_on_needs_complete_settings(world, instance_admin):
    response = instance_admin.patch("/api/instances/search/settings/", {"enabled": True}, format="json")
    assert response.status_code == 400 and response.json()["code"] == "EMBEDDINGS_INCOMPLETE"


def test_backfill_from_god_mode(world, instance_admin, django_capture_on_commit_callbacks):
    with mock.patch.object(run_search_backfill, "delay") as queued:
        with django_capture_on_commit_callbacks(execute=True):
            response = instance_admin.post("/api/instances/search/backfill/", {"rebuild": True}, format="json")
        assert response.status_code == 202
        assert response.json()["status"] == "queued" and response.json()["rebuild"] is True
        queued.assert_called_once_with(response.json()["id"])
        again = instance_admin.post("/api/instances/search/backfill/", {}, format="json")
        assert again.status_code == 409 and again.json()["code"] == "BACKFILL_RUNNING"
    assert instance_admin.post("/api/instances/search/backfill/", {"rebuild": "yes"}, format="json").status_code == 400
    status = instance_admin.get("/api/instances/search/backfill/").json()
    assert status["id"] == response.json()["id"] and status["requested_by"] == "god@example.com"
    settings_payload = instance_admin.get("/api/instances/search/settings/").json()
    assert settings_payload["backfill"]["id"] == status["id"]
    assert settings_payload["index"][DocumentKind.WORK_ITEM] > 0


def test_vectors_endpoint_without_pgvector(world, instance_admin):
    from plane.search import config as search_config

    if search_config.vector_extension()["installed"]:
        pytest.skip("this database has the vector extension installed")
    response = instance_admin.post("/api/instances/search/vectors/", {}, format="json")
    assert response.status_code == 400 and response.json()["code"] == "EMBEDDINGS_INCOMPLETE"
    instance_admin.patch("/api/instances/search/settings/", {"dimensions": 8}, format="json")
    response = instance_admin.post("/api/instances/search/vectors/", {}, format="json")
    assert response.status_code == 409 and response.json()["code"] == "VECTORS_UNAVAILABLE"


def test_search_vectors_command_without_pgvector(world):
    from plane.search import config as search_config

    if search_config.vector_extension()["available"]:
        pytest.skip("this database has pgvector (test_vectors.py covers it)")
    out = StringIO()
    call_command("search_vectors", "status", stdout=out)
    assert '"ready": false' in out.getvalue()
    with pytest.raises(CommandError, match="pgvector"):
        call_command("search_vectors", "enable", "--dimensions", "8", stdout=StringIO())
    out = StringIO()
    call_command("search_vectors", "disable", stdout=out)
    assert "no embeddings table" in out.getvalue()


def test_embed_task_does_nothing_without_settings(world):
    from plane.search.tasks import embed_search_documents

    assert embed_search_documents() == {"skipped": "disabled"}


def test_page_link_changes_need_no_reindex(world):
    page = world.pages["open_public"]
    assert found(search(world.member.session, world.workspace.slug, "openpublicpage")) == set()
    ProjectPage.objects.create(project=world.projects["app"], page=page, workspace=world.workspace)
    assert found(search(world.member.session, world.workspace.slug, "openpublicpage")) == {("page", str(page.id))}
