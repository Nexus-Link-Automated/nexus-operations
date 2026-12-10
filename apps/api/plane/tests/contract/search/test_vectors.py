# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""The optional pgvector path: embeddings, hybrid ranking, and the guards around the embeddings endpoint.

These run only against a database whose server has pgvector (for example the `pgvector/pgvector:pg15` image); the
regular test database has none, so they are skipped there. The endpoint is a fake: a bag of words hashed into
`DIMS` buckets, so texts sharing words are near each other.
"""

import hashlib
import math
import re
from io import StringIO
from unittest import mock

import pytest
from django.core.management import call_command
from django.db import connection

from plane.db.models import Issue
from plane.license.models import InstanceConfiguration
from plane.search import config as search_config
from plane.search import vectors
from plane.search.indexing import index_entity
from plane.search.models import DocumentKind, SearchDocument, SearchEmbeddingUsage

from .conftest import search

DIMS = 64


def _has_pgvector():
    with connection.cursor() as cursor:
        cursor.execute("SELECT 1 FROM pg_available_extensions WHERE name = 'vector'")
        return cursor.fetchone() is not None


pytestmark = [pytest.mark.django_db]


@pytest.fixture(autouse=True)
def _need_pgvector(db):
    if not _has_pgvector():
        pytest.skip("this PostgreSQL server has no pgvector (run against pgvector/pgvector:pg15)")


def fake_vector(text, dims=DIMS):
    vector = [0.0] * dims
    for word in re.findall(r"[a-z0-9]+", text.lower()):
        vector[int(hashlib.md5(word.encode()).hexdigest(), 16) % dims] += 1.0
    norm = math.sqrt(sum(v * v for v in vector)) or 1.0
    return [v / norm for v in vector]


class FakeEndpoint:
    def __init__(self, dims=DIMS, status=200, model_dims=None):
        self.dims, self.status, self.model_dims = dims, status, model_dims
        self.calls = []

    def __call__(self, url, json=None, headers=None, timeout=None, allow_redirects=None):
        self.calls.append({"url": url, "json": json, "headers": headers})
        size = json.get("dimensions") or self.model_dims or self.dims
        response = mock.Mock(status_code=self.status)
        response.json.return_value = {
            "data": [{"index": i, "embedding": fake_vector(text, size)} for i, text in enumerate(json["input"])],
            "usage": {"total_tokens": sum(len(text.split()) for text in json["input"])},
        }
        return response


def configure(**overrides):
    values = {
        "SEARCH_EMBEDDINGS_ENABLED": "1",
        "SEARCH_EMBEDDINGS_BASE_URL": "https://embeddings.example.com/v1",
        "SEARCH_EMBEDDINGS_MODEL": "fake-embed",
        "SEARCH_EMBEDDINGS_API_KEY": "",
        "SEARCH_EMBEDDINGS_DIMENSIONS": str(DIMS),
        "SEARCH_EMBEDDINGS_DAILY_TOKEN_LIMIT": "1000000",
        **overrides,
    }
    for key, value in values.items():
        InstanceConfiguration.objects.update_or_create(key=key, defaults={"value": value, "category": "SEARCH"})
    search_config.forget_probes()


@pytest.fixture
def endpoint():
    fake = FakeEndpoint()
    with mock.patch("plane.search.vectors.requests.post", side_effect=fake):
        yield fake


@pytest.fixture
def ready(world, endpoint):
    configure()
    call_command("search_vectors", "enable", stdout=StringIO())
    vectors._needs_dimensions.clear()
    return world


def _item(world, name, description="", project="app"):
    issue = Issue.objects.create(
        name=name,
        description_html=f"<p>{description}</p>",
        project=world.projects[project],
        workspace=world.workspace,
        state=world.states[project]["todo"],
    )
    index_entity(DocumentKind.WORK_ITEM, issue.id)
    return issue


def test_enable_creates_the_extension_and_table(ready):
    assert vectors.table_dimensions() == DIMS
    assert vectors.readiness() == (True, "")
    with connection.cursor() as cursor:
        cursor.execute("SELECT indexname FROM pg_indexes WHERE tablename = %s", [vectors.TABLE])
        assert f"{vectors.TABLE}_hnsw" in {row[0] for row in cursor.fetchall()}


def test_embedding_runs_in_batches_and_skips_unchanged(ready, endpoint, settings):
    total = SearchDocument.objects.count()
    result = vectors.embed_pending()
    assert result["embedded"] == total and result["stopped"] == ""
    assert SearchDocument.objects.exclude(embedded_hash=vectors.F("content_hash")).count() == 0
    assert all(call["url"] == "https://embeddings.example.com/v1/embeddings" for call in endpoint.calls)
    assert all(len(call["json"]["input"]) <= vectors.INPUTS_PER_REQUEST for call in endpoint.calls)
    usage = SearchEmbeddingUsage.objects.get()
    assert usage.tokens > 0 and usage.requests == len(endpoint.calls)
    calls = len(endpoint.calls)
    assert vectors.embed_pending()["embedded"] == 0
    assert len(endpoint.calls) == calls  # nothing changed, nothing sent
    issue = ready.items["app_admin"]
    issue.name = "Zebra crossing logout"
    issue.save()
    index_entity(DocumentKind.WORK_ITEM, issue.id)
    assert vectors.embed_pending()["embedded"] == 1


def test_api_key_is_sent_as_a_bearer_token(ready, endpoint):
    configure(SEARCH_EMBEDDINGS_API_KEY="")
    from plane.license.utils.encryption import encrypt_data

    InstanceConfiguration.objects.update_or_create(
        key="SEARCH_EMBEDDINGS_API_KEY", defaults={"value": encrypt_data("sk-test"), "is_encrypted": True}
    )
    vectors.embed_pending(max_docs=1)
    assert endpoint.calls[-1]["headers"]["Authorization"] == "Bearer sk-test"


def test_hybrid_search_finds_by_meaning_within_permissions(ready, endpoint):
    world = ready
    near = _item(world, "Purple", "")
    hidden = _item(world, "Purple", "", project="secret")
    vectors.embed_pending()
    # Both words must match in full text, so only the nearest-neighbour list can find "Purple" for this query.
    response = search(world.member.session, world.workspace.slug, "purple elephant")
    body = response.json()
    assert body["mode"] == "hybrid"
    ids = [r["id"] for r in body["results"]]
    assert str(near.id) in ids and str(hidden.id) not in ids
    # The admin may see both.
    ids = [r["id"] for r in search(world.admin.session, world.workspace.slug, "purple elephant").json()["results"]]
    assert {str(near.id), str(hidden.id)} <= set(ids)
    # Full-text matches still come first when they exist, fused by rank.
    exact = _item(world, "Purple elephant parade", "")
    vectors.embed_pending()
    ids = [r["id"] for r in search(world.admin.session, world.workspace.slug, "purple elephant").json()["results"]]
    assert ids[0] == str(exact.id)


def test_permission_matrix_holds_in_hybrid_mode(ready, endpoint):
    from .test_permissions import _expected

    vectors.embed_pending()
    for who in ("admin", "member", "guest", "bot"):
        response = search(ready.people[who].session, ready.workspace.slug, "zebra", limit=50)
        assert response.json()["mode"] == "hybrid"
        assert {(r["type"], r["id"]) for r in response.json()["results"]} <= _expected(ready, who)


def test_daily_token_limit_stops_embedding_and_search_falls_back(ready, endpoint):
    configure(SEARCH_EMBEDDINGS_DAILY_TOKEN_LIMIT="1")
    result = vectors.embed_pending()
    assert "token limit" in result["stopped"] and result["embedded"] == 0
    assert endpoint.calls == []
    response = search(ready.member.session, ready.workspace.slug, "zebra")
    assert response.status_code == 200 and response.json()["mode"] == "fulltext"
    assert response.json()["results"]


def test_requests_per_minute_limit(ready, endpoint, settings):
    settings.SEARCH_EMBEDDINGS_REQUESTS_PER_MINUTE = 1
    vectors.embed(["a"])
    with pytest.raises(vectors.EmbeddingError, match="Too many"):
        vectors.embed(["b"])


def test_endpoint_failure_is_recorded_and_search_still_works(ready):
    failing = FakeEndpoint(status=500)
    with mock.patch("plane.search.vectors.requests.post", side_effect=failing):
        assert "answered 500" in vectors.embed_pending()["stopped"]
        response = search(ready.member.session, ready.workspace.slug, "zebra")
    assert response.json()["mode"] == "fulltext" and response.json()["results"]
    usage = SearchEmbeddingUsage.objects.get()
    assert usage.failures >= 1 and "500" in usage.last_error


def test_model_of_another_size_is_asked_for_the_configured_one(ready):
    bigger = FakeEndpoint(model_dims=128)
    with mock.patch("plane.search.vectors.requests.post", side_effect=bigger):
        vectors.embed(["hello"])
    assert "dimensions" not in bigger.calls[0]["json"] and bigger.calls[1]["json"]["dimensions"] == DIMS


def test_table_of_another_size_needs_recreate(ready):
    vectors.embed_pending()
    with pytest.raises(vectors.EmbeddingError, match="recreate"):
        vectors.ensure_table(32)
    assert vectors.ensure_table(32, recreate=True) == "recreated"
    assert vectors.table_dimensions() == 32
    assert SearchDocument.objects.filter(embedded_hash__isnull=False).count() == 0
    # The settings still say 64: not ready, and searching stays full text.
    assert vectors.readiness() == (False, "dimension_mismatch")


def test_embeddings_go_with_their_document(ready):
    vectors.embed_pending()
    issue = ready.items["secret"]
    doc = SearchDocument.objects.get(kind=DocumentKind.WORK_ITEM, entity_id=issue.id)
    issue.delete(soft=False)
    with connection.cursor() as cursor:
        cursor.execute(f"SELECT count(*) FROM {vectors.TABLE} WHERE document_id = %s", [doc.id])
        assert cursor.fetchone()[0] == 0


def test_the_table_is_created_on_demand_by_the_embedding_run(world, endpoint):
    configure()
    with connection.cursor() as cursor:
        cursor.execute("CREATE EXTENSION IF NOT EXISTS vector")
    vectors.drop_table()
    assert vectors.embed_pending()["embedded"] > 0
    assert vectors.table_dimensions() == DIMS


def test_disable_drops_the_table(ready):
    out = StringIO()
    call_command("search_vectors", "disable", stdout=out)
    assert "dropped" in out.getvalue() and vectors.table_dimensions() is None
    assert vectors.readiness() == (False, "table_missing")


def test_status_for_god_mode(ready):
    vectors.embed_pending()
    status = vectors.status()
    assert status["ready"] and status["extension"]["installed"]
    assert status["documents"] == status["embedded_documents"] > 0
    assert status["tokens_today"] > 0 and status["table_dimensions"] == DIMS


def test_ask_uses_the_nearest_chunk_for_meaning_only_hits(ready, endpoint):
    world = ready
    page_item = _item(world, "Purple", "the purple team owns the parade float budget")
    vectors.embed_pending()
    stub_calls = []

    def stub(task, prompt, *args):
        stub_calls.append(prompt)
        return "It is the purple team [1]."

    with (
        mock.patch("plane.search.config.llm_configured", return_value=True),
        mock.patch("plane.app.views.external.base.get_llm_config", return_value=("k", "gpt-4o-mini", "openai")),
        mock.patch("plane.search.ask.complete", side_effect=stub),
    ):
        response = world.member.session.post(
            f"/api/workspaces/{world.workspace.slug}/workspace-search/ask/",
            {"question": "who owns the elephant budget?"},
            format="json",
        )
    body = response.json()
    assert str(page_item.id) in {s["id"] for s in body["sources"]}
    assert "parade float budget" in stub_calls[0]

    # Once the item is edited, its embedded piece is old text: the model gets the item as it is now instead.
    Issue.objects.filter(pk=page_item.pk).update(
        description_html="<p>the purple team owns the parade float</p>",
        description_stripped="the purple team owns the parade float",
    )
    stub_calls.clear()
    with (
        mock.patch("plane.search.config.llm_configured", return_value=True),
        mock.patch("plane.app.views.external.base.get_llm_config", return_value=("k", "gpt-4o-mini", "openai")),
        mock.patch("plane.search.ask.complete", side_effect=stub),
    ):
        world.member.session.post(
            f"/api/workspaces/{world.workspace.slug}/workspace-search/ask/",
            {"question": "who owns the elephant budget?"},
            format="json",
        )
    if stub_calls:
        assert "parade float budget" not in stub_calls[0]


def test_god_mode_prepares_the_table(world, endpoint):
    from django.utils import timezone
    from rest_framework.test import APIClient

    from plane.db.models import User
    from plane.license.models import Instance, InstanceAdmin

    configure()
    with connection.cursor() as cursor:
        cursor.execute("CREATE EXTENSION IF NOT EXISTS vector")
    vectors.drop_table()
    instance = Instance.objects.first() or Instance.objects.create(
        instance_name="T", instance_id="t", current_version="1", last_checked_at=timezone.now()
    )
    god = User.objects.create(email="god2@example.com", username="god2")
    InstanceAdmin.objects.create(instance=instance, user=god, role=20)
    client = APIClient()
    client.force_authenticate(user=god)
    response = client.post("/api/instances/search/vectors/", {}, format="json")
    assert response.status_code == 200 and response.json()["result"] == "created"
    assert response.json()["vectors"]["ready"] is True
