# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Optional embeddings: nearest-neighbour search fused with full text, where the database has pgvector.

Nothing here is needed for search to work. It is used only when all of these hold:
- God mode → Search has embeddings turned on, with an OpenAI-compatible base URL, a model and the vector size;
- the `vector` extension is installed in the database (`python manage.py search_vectors enable`, or a DBA);
- the embeddings table exists with that vector size. It is created on demand, by that command or by the first
  embedding run, never by a migration, so migrating never needs pgvector.

Rows are embedded in Celery (`embed_pending`, every minute from beat), a batch at a time:
- a document is embedded again only when its text changed (`content_hash` against `embedded_hash`);
- `SEARCH_EMBEDDINGS_REQUESTS_PER_MINUTE` limits calls to the endpoint, shared by every worker (cache counter);
- the daily token limit (God mode) stops embedding for the rest of the UTC day once used, counting the endpoint's
  reported usage (or an estimate of 4 characters a token). Searches stop using embeddings too and fall back to full
  text.

Each document is cut into at most `MAX_CHUNKS` pieces of about `CHUNK_CHARS` characters, title first.
"""

import hashlib
import logging
import time
from datetime import timedelta

import requests
from django.conf import settings
from django.core.cache import cache
from django.db import connection, transaction
from django.db.models import F
from django.utils import timezone

from plane.search import config as search_config
from plane.search.models import SearchDocument, SearchEmbeddingUsage

logger = logging.getLogger("plane.search")

TABLE = "search_document_embeddings"
CHUNK_CHARS = 1500
MAX_CHUNKS = 4
INPUTS_PER_REQUEST = 64
DOCS_PER_RUN = 256
HNSW_MAX_DIMENSIONS = 2000


class EmbeddingError(Exception):
    pass


def _setting(name, default):
    try:
        return type(default)(getattr(settings, name, default))
    except (TypeError, ValueError):
        return default


def table_dimensions() -> int | None:
    """The vector size of the embeddings table, or None when it does not exist."""
    with connection.cursor() as cursor:
        cursor.execute(
            "SELECT a.atttypmod FROM pg_attribute a WHERE a.attrelid = to_regclass(%s) AND a.attname = 'embedding'",
            [TABLE],
        )
        row = cursor.fetchone()
    return int(row[0]) if row else None


def ensure_table(dimensions: int, *, recreate: bool = False) -> str:
    """Create the embeddings table for `dimensions` (the `vector` extension must be installed). Returns what it did.

    A table of another size is left alone unless `recreate`: then it is dropped, and every document is embedded again.
    """
    if not 0 < dimensions <= search_config.MAX_DIMENSIONS:
        raise EmbeddingError(f"The vector size must be between 1 and {search_config.MAX_DIMENSIONS}.")
    search_config.forget_probes()
    if not search_config.vector_extension()["installed"]:
        raise EmbeddingError("The vector extension is not installed in this database.")
    current = table_dimensions()
    if current == dimensions:
        return "exists"
    with transaction.atomic(), connection.cursor() as cursor:
        if current is not None:
            if not recreate:
                raise EmbeddingError(
                    f"The embeddings table holds vectors of size {current}, not {dimensions}. "
                    "Run `search_vectors enable --recreate` to start again with the new size."
                )
            cursor.execute(f"DROP TABLE {TABLE}")
        cursor.execute(
            f"""
            CREATE TABLE {TABLE} (
                id bigserial PRIMARY KEY,
                document_id uuid NOT NULL REFERENCES {SearchDocument._meta.db_table} (id) ON DELETE CASCADE,
                chunk smallint NOT NULL,
                content text NOT NULL,
                embedding vector({int(dimensions)}) NOT NULL,
                model varchar(255) NOT NULL,
                created_at timestamptz NOT NULL DEFAULT now(),
                UNIQUE (document_id, chunk)
            )
            """
        )
        if dimensions <= HNSW_MAX_DIMENSIONS:
            try:
                with transaction.atomic():
                    cursor.execute(f"CREATE INDEX {TABLE}_hnsw ON {TABLE} USING hnsw (embedding vector_cosine_ops)")
            except Exception:  # pgvector before 0.5 has no HNSW: exact search, slower on big tables
                logger.warning("search: no HNSW index for embeddings (pgvector older than 0.5?)")
        SearchDocument.objects.update(embedded_hash=None)
    search_config.forget_probes()
    return "recreated" if current is not None else "created"


def drop_table() -> bool:
    exists = table_dimensions() is not None
    if exists:
        with connection.cursor() as cursor:
            cursor.execute(f"DROP TABLE {TABLE}")
        SearchDocument.objects.update(embedded_hash=None)
    search_config.forget_probes()
    return exists


def readiness(settings_=None) -> tuple[bool, str]:
    """(ready, why not). Ready: settings complete, extension installed, table of the right size."""
    settings_ = settings_ or search_config.embedding_settings()
    if not settings_.enabled:
        return False, "disabled"
    if not settings_.complete:
        return False, "incomplete_settings"
    extension = search_config.vector_extension()
    if not extension["available"]:
        return False, "extension_unavailable"
    if not extension["installed"]:
        return False, "extension_not_installed"
    dims = search_config._probe("vector_table", table_dimensions)
    if dims is None:
        return False, "table_missing"
    if dims != settings_.dimensions:
        return False, "dimension_mismatch"
    return True, ""


# Cost guard and rate limit -------------------------------------------------------------------------------------


def _today():
    return timezone.now().date()


def tokens_used_today() -> int:
    usage = SearchEmbeddingUsage.objects.filter(day=_today()).first()
    return usage.tokens if usage else 0


def _estimate_tokens(texts) -> int:
    return sum(len(text) // 4 + 1 for text in texts)


def _record_usage(tokens=0, failed=False, error=""):
    SearchEmbeddingUsage.objects.get_or_create(day=_today())
    updates = {"tokens": F("tokens") + tokens, "requests": F("requests") + 1}
    if failed:
        updates["failures"] = F("failures") + 1
        updates["last_error"] = error[:500]
    SearchEmbeddingUsage.objects.filter(day=_today()).update(**updates)


def _take_request_slot() -> bool:
    """One call to the endpoint, within `SEARCH_EMBEDDINGS_REQUESTS_PER_MINUTE` across all workers."""
    limit = _setting("SEARCH_EMBEDDINGS_REQUESTS_PER_MINUTE", 60)
    key = f"search:embed-requests:{int(time.time() // 60)}"
    try:
        cache.add(key, 0, timeout=120)
        return cache.incr(key) <= limit
    except Exception:
        logger.exception("search: rate limit counter unavailable")
        return False


def _within_budget(settings_, texts) -> bool:
    return tokens_used_today() + _estimate_tokens(texts) <= settings_.daily_token_limit


# The endpoint ----------------------------------------------------------------------------------------------------

# Whether the endpoint needs `dimensions` to give vectors of the configured size, per (url, model, size).
_needs_dimensions: dict = {}


def _post(settings_, texts, with_dimensions, timeout):
    headers = {"Content-Type": "application/json"}
    if settings_.api_key:
        headers["Authorization"] = f"Bearer {settings_.api_key}"
    body = {"model": settings_.model, "input": texts}
    if with_dimensions:
        body["dimensions"] = settings_.dimensions
    response = requests.post(
        f"{settings_.base_url}/embeddings", json=body, headers=headers, timeout=timeout, allow_redirects=False
    )
    if response.status_code != 200:
        raise EmbeddingError(f"The embeddings endpoint answered {response.status_code}.")
    try:
        payload = response.json()
        data = sorted(payload["data"], key=lambda item: item.get("index", 0))
        vectors = [[float(value) for value in item["embedding"]] for item in data]
    except (ValueError, KeyError, TypeError) as exc:
        raise EmbeddingError("The embeddings endpoint's answer is not an embeddings list.") from exc
    if len(vectors) != len(texts):
        raise EmbeddingError("The embeddings endpoint returned a different number of vectors.")
    usage = payload.get("usage") or {}
    tokens = usage.get("total_tokens") or usage.get("prompt_tokens") or _estimate_tokens(texts)
    return vectors, int(tokens)


def embed(texts: list[str], settings_=None, *, timeout=60) -> list[list[float]]:
    """Vectors for `texts`, within the rate limit and the daily token limit. Raises EmbeddingError."""
    settings_ = settings_ or search_config.embedding_settings()
    if not _within_budget(settings_, texts):
        raise EmbeddingError("The daily embeddings token limit is used up.")
    if not _take_request_slot():
        raise EmbeddingError("Too many embeddings requests this minute.")
    key = (settings_.base_url, settings_.model, settings_.dimensions)
    with_dimensions = _needs_dimensions.get(key, False)
    try:
        vectors, tokens = _post(settings_, texts, with_dimensions, timeout)
        if vectors and len(vectors[0]) != settings_.dimensions and not with_dimensions:
            # The model's own size differs: ask for the configured one (models that can shorten their vectors).
            _record_usage(tokens)
            if not _take_request_slot():
                raise EmbeddingError("Too many embeddings requests this minute.")
            vectors, tokens = _post(settings_, texts, True, timeout)
            _needs_dimensions[key] = True
        if any(len(vector) != settings_.dimensions for vector in vectors):
            raise EmbeddingError(
                f"The model returns vectors of size {len(vectors[0])}, not {settings_.dimensions}: fix the vector size."
            )
    except requests.RequestException as exc:
        _record_usage(0, failed=True, error=exc.__class__.__name__)
        raise EmbeddingError("The embeddings endpoint could not be reached.") from exc
    except EmbeddingError as exc:
        _record_usage(0, failed=True, error=str(exc))
        raise
    _record_usage(tokens)
    return vectors


def _literal(vector) -> str:
    return "[" + ",".join(repr(float(value)) for value in vector) + "]"


def chunks(doc) -> list[str]:
    text = (doc.title + "\n\n" + doc.body).strip() if doc.title else doc.body.strip()
    pieces = []
    while text and len(pieces) < MAX_CHUNKS:
        if len(text) <= CHUNK_CHARS:
            pieces.append(text)
            break
        cut = text.rfind(" ", CHUNK_CHARS // 2, CHUNK_CHARS)
        cut = cut if cut > 0 else CHUNK_CHARS
        pieces.append(text[:cut].strip())
        text = text[cut:].strip()
    return pieces


def embed_pending(max_docs: int | None = None) -> dict:
    """Embed documents whose text changed since they were last embedded, newest first (Celery, every minute)."""
    settings_ = search_config.embedding_settings()
    ready, reason = readiness(settings_)
    if not ready:
        if settings_.complete and reason == "table_missing" and search_config.vector_extension()["installed"]:
            ensure_table(settings_.dimensions)  # created on demand, the first time it is needed
            ready, reason = readiness(settings_)
        if not ready:
            return {"skipped": reason}
    max_docs = max_docs or _setting("SEARCH_EMBEDDINGS_DOCS_PER_RUN", DOCS_PER_RUN)
    stale = list(
        SearchDocument.objects.exclude(embedded_hash=F("content_hash"))
        .order_by(F("source_updated_at").desc(nulls_last=True))
        .only("id", "title", "body", "content_hash")[:max_docs]
    )
    done, failed, stopped = 0, 0, ""
    batch: list = []  # (doc, chunk index, text)

    def flush():
        nonlocal done
        if not batch:
            return
        vectors = embed([text for _, _, text in batch], settings_)
        _store(batch, vectors, settings_.model)
        done += len({doc.id for doc, _, _ in batch})
        batch.clear()

    try:
        for doc in stale:
            pieces = chunks(doc)
            if not pieces:
                SearchDocument.objects.filter(pk=doc.pk, content_hash=doc.content_hash).update(
                    embedded_hash=doc.content_hash
                )
                continue
            if len(batch) + len(pieces) > INPUTS_PER_REQUEST:
                flush()
            batch.extend((doc, index, text) for index, text in enumerate(pieces))
        flush()
    except EmbeddingError as exc:
        failed = len({doc.id for doc, _, _ in batch})
        stopped = str(exc)
        logger.warning("search: embedding stopped: %s", exc)
    return {"embedded": done, "failed": failed, "stopped": stopped, "remaining": max(0, len(stale) - done)}


def _store(batch, vectors, model):
    by_doc: dict = {}
    for (doc, index, text), vector in zip(batch, vectors):
        by_doc.setdefault(doc, []).append((index, text, vector))
    with transaction.atomic(), connection.cursor() as cursor:
        for doc, rows in by_doc.items():
            cursor.execute(f"DELETE FROM {TABLE} WHERE document_id = %s", [doc.id])
            for index, text, vector in rows:
                cursor.execute(
                    f"INSERT INTO {TABLE} (document_id, chunk, content, embedding, model) "
                    "VALUES (%s, %s, %s, %s::vector, %s)",
                    [doc.id, index, text, _literal(vector), model],
                )
            # Only if the text is still what was embedded; otherwise it is embedded again next run.
            SearchDocument.objects.filter(pk=doc.id, content_hash=doc.content_hash).update(
                embedded_hash=doc.content_hash
            )


# Searching -------------------------------------------------------------------------------------------------------


def _query_vector(reader, text, settings_):
    """The query's vector, kept 10 minutes per reader (never shared: what someone searched for is theirs)."""
    digest = hashlib.sha256(f"{settings_.model}:{settings_.dimensions}:{text}".encode()).hexdigest()
    key = f"search:query-vector:{reader.user.id}:{digest}"
    try:
        cached = cache.get(key)
    except Exception:
        cached = None
    if cached:
        return cached
    vector = embed([text], settings_, timeout=_setting("SEARCH_EMBEDDINGS_QUERY_TIMEOUT", 5))[0]
    try:
        cache.set(key, vector, timeout=600)
    except Exception:
        pass
    return vector


def nearest_hits(reader, query, filters, window):
    """The nearest documents the reader may see, best chunk per result, or None when embeddings are not in use."""
    from plane.search.query import Hit, documents_in_scope

    if len(query.text) < 3 or not filters.kinds():
        return None
    settings_ = search_config.embedding_settings()
    ready, _ = readiness(settings_)
    if not ready:
        return None
    try:
        vector = _query_vector(reader, query.text, settings_)
    except EmbeddingError as exc:
        logger.info("search: full text only, the query could not be embedded: %s", exc)
        return None
    scope_sql, scope_params = documents_in_scope(reader, filters).values("id").query.sql_with_params()
    max_distance = _setting("SEARCH_VECTOR_MAX_DISTANCE", 0.65)
    docs = SearchDocument._meta.db_table
    with connection.cursor() as cursor:
        cursor.execute(
            f"""
            SELECT e.document_id, d.kind, d.issue_id, d.page_id, d.source_updated_at, e.content,
                   e.embedding <=> %s::vector AS distance
            FROM {TABLE} e JOIN {docs} d ON d.id = e.document_id
            WHERE e.document_id IN ({scope_sql})
            ORDER BY distance
            LIMIT %s
            """,
            [_literal(vector), *scope_params, window * MAX_CHUNKS * 2],
        )
        rows = cursor.fetchall()
    hits, seen = [], set()
    for doc_id, kind, issue_id, page_id, updated, content, distance in rows:
        if distance is None or distance > max_distance:
            continue
        group = ("work_item", issue_id) if issue_id else ("page", page_id)
        if group in seen:
            continue
        seen.add(group)
        hits.append(
            Hit(
                type=group[0],
                id=doc_id,
                score=1.0 - float(distance),
                updated=updated,
                group=group,
                matched_text=False,
                extra={"chunk": content},
            )
        )
        if len(hits) >= window:
            break
    return hits


def status() -> dict:
    """For God mode: what is set up, and how far embedding has got."""
    settings_ = search_config.embedding_settings()
    search_config.forget_probes()
    ready, reason = readiness(settings_)
    extension = search_config.vector_extension()
    dims = table_dimensions() if extension["installed"] else None
    total = SearchDocument.objects.count()
    embedded = SearchDocument.objects.filter(embedded_hash=F("content_hash")).count()
    usage = SearchEmbeddingUsage.objects.filter(day=_today()).first()
    week = SearchEmbeddingUsage.objects.filter(day__gt=_today() - timedelta(days=7)).order_by("-day")
    return {
        "ready": ready,
        "reason": reason,
        "extension": extension,
        "table_dimensions": dims,
        "documents": total,
        "embedded_documents": embedded,
        "tokens_today": usage.tokens if usage else 0,
        "daily_token_limit": settings_.daily_token_limit,
        "requests_today": usage.requests if usage else 0,
        "failures_today": usage.failures if usage else 0,
        "last_error": usage.last_error if usage else "",
        "last_7_days": [{"day": row.day, "tokens": row.tokens, "requests": row.requests} for row in week],
    }
