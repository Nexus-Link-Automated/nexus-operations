# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Keeping `SearchDocument` rows in step with work items, comments and pages.

A save queues `tasks.index_search_entity` once the transaction commits, at most once per entity per
`SEARCH_INDEX_DEBOUNCE_SECONDS` (a description typed into the editor saves many times a minute). The task reads the
entity as it is then and writes its row, or removes it when the entity was deleted. A row whose text did not change
is left alone (`content_hash`), and so are its embeddings.

The backfill (`backfill.py`) uses the same `index_rows`, a batch at a time.
"""

import hashlib
import logging

from django.conf import settings
from django.contrib.postgres.search import SearchVector
from django.core.cache import cache
from django.db import transaction
from django.db.models import BooleanField, ExpressionWrapper, Q

from plane.db.models import Issue, IssueComment, Page
from plane.search.config import text_config
from plane.search.models import DocumentKind, SearchDocument

logger = logging.getLogger("plane.search")

# Longer text is cut: a tsvector holds at most 1 MB, and nobody searches past the first hundred thousand characters.
MAX_BODY_CHARS = 100_000
MAX_TITLE_CHARS = 1_000


def debounce_seconds() -> int:
    try:
        return max(0, int(getattr(settings, "SEARCH_INDEX_DEBOUNCE_SECONDS", 5)))
    except (TypeError, ValueError):
        return 5


def _pending_key(kind, entity_id):
    return f"search:pending:{kind}:{entity_id}"


def schedule(kind: str, entity_id) -> None:
    """Index the entity soon after this transaction commits; saves within the debounce window share one run."""

    def enqueue():
        from plane.search.tasks import index_search_entity

        delay = debounce_seconds()
        try:
            # The key outlives the countdown a little, so a slow broker never lets two runs through.
            if cache.add(_pending_key(kind, entity_id), 1, timeout=delay + 60):
                try:
                    index_search_entity.apply_async((kind, str(entity_id)), countdown=delay)
                except Exception:
                    # Nothing was queued: let the next save try again rather than wait out the flag.
                    clear_pending(kind, entity_id)
                    raise
        except Exception:  # the index catching up later never fails the save that changed it
            logger.exception("search: could not queue indexing of %s %s", kind, entity_id)

    transaction.on_commit(enqueue)


def clear_pending(kind, entity_id) -> None:
    """The run is starting: a save from now on queues another one."""
    try:
        cache.delete(_pending_key(kind, entity_id))
    except Exception:
        logger.exception("search: could not clear the pending flag of %s %s", kind, entity_id)


def content_hash(title: str, body: str, config: str) -> str:
    digest = hashlib.sha256()
    for part in (config, title, body):
        digest.update(part.encode("utf-8", "surrogatepass"))
        digest.update(b"\x00")
    return digest.hexdigest()


def search_vector_expression(config: str):
    """Title (A) and body (B), stemmed in `config` and, unless it is `simple` already, also as written."""
    vector = SearchVector("title", weight="A", config=config) + SearchVector("body", weight="B", config=config)
    if config != "simple":
        vector = (
            vector
            + SearchVector("title", weight="A", config="simple")
            + SearchVector("body", weight="B", config="simple")
        )
    return vector


def _clean(text, limit):
    # NUL cannot be stored in a Postgres text column.
    return (text or "").replace("\x00", " ")[:limit]


# What each kind indexes, read straight from its table (deleted rows included, so they can be removed).
def _work_item_rows(queryset):
    for row in queryset.values(
        "id",
        "workspace_id",
        "project_id",
        "name",
        "description_stripped",
        "deleted_at",
        "is_draft",
        "created_at",
        "updated_at",
    ):
        yield {
            "entity_id": row["id"],
            "gone": bool(row["deleted_at"] or row["is_draft"]),
            "workspace_id": row["workspace_id"],
            "project_id": row["project_id"],
            "issue_id": row["id"],
            "comment_id": None,
            "page_id": None,
            "title": row["name"],
            "body": row["description_stripped"],
            "created": row["created_at"],
            "updated": row["updated_at"],
        }


def _comment_rows(queryset):
    for row in queryset.values(
        "id",
        "workspace_id",
        "project_id",
        "issue_id",
        "comment_stripped",
        "deleted_at",
        "issue__deleted_at",
        "created_at",
        "updated_at",
    ):
        yield {
            "entity_id": row["id"],
            "gone": bool(row["deleted_at"] or row["issue__deleted_at"]),
            "workspace_id": row["workspace_id"],
            "project_id": row["project_id"],
            "issue_id": row["issue_id"],
            "comment_id": row["id"],
            "page_id": None,
            # A comment's title is its work item's, read live when it is shown; only its own words are indexed.
            "title": "",
            "body": row["comment_stripped"],
            "created": row["created_at"],
            "updated": row["updated_at"],
        }


def _page_rows(queryset):
    for row in queryset.values(
        "id", "workspace_id", "name", "description_stripped", "deleted_at", "created_at", "updated_at"
    ):
        yield {
            "entity_id": row["id"],
            "gone": bool(row["deleted_at"]),
            "workspace_id": row["workspace_id"],
            "project_id": None,
            "issue_id": None,
            "comment_id": None,
            "page_id": row["id"],
            "title": row["name"],
            "body": row["description_stripped"],
            "created": row["created_at"],
            "updated": row["updated_at"],
        }


SOURCES = {
    DocumentKind.WORK_ITEM: (Issue.all_objects, _work_item_rows),
    DocumentKind.COMMENT: (IssueComment.all_objects, _comment_rows),
    DocumentKind.PAGE: (Page.all_objects, _page_rows),
}


def source_queryset(kind):
    manager, _ = SOURCES[kind]
    return manager.all()


def index_rows(kind: str, rows, *, force: bool = False) -> dict:
    """Write the rows of one kind; remove the ones that are gone. Returns {"indexed", "unchanged", "removed"}."""
    config = text_config()
    rows = list(rows)
    gone = [row["entity_id"] for row in rows if row["gone"]]
    live = [row for row in rows if not row["gone"]]
    removed = 0
    if gone:
        removed, _ = SearchDocument.objects.filter(kind=kind, entity_id__in=gone).delete()
        if kind == DocumentKind.WORK_ITEM:
            # A deleted work item's comments go with it.
            SearchDocument.objects.filter(kind=DocumentKind.COMMENT, issue_id__in=gone).delete()
    # Only what the comparison needs: the stored text and vector can be large, and are rewritten whole anyway.
    existing = {
        doc.entity_id: doc
        for doc in SearchDocument.objects.filter(kind=kind, entity_id__in=[row["entity_id"] for row in live])
        .defer("title", "body", "search_vector")
        .annotate(has_vector=ExpressionWrapper(Q(search_vector__isnull=False), output_field=BooleanField()))
    }
    to_create, to_update, changed = [], [], []
    for row in live:
        title = _clean(row["title"], MAX_TITLE_CHARS)
        body = _clean(row["body"], MAX_BODY_CHARS)
        digest = content_hash(title, body, config)
        fields = {
            "workspace_id": row["workspace_id"],
            "project_id": row["project_id"],
            "issue_id": row["issue_id"],
            "comment_id": row["comment_id"],
            "page_id": row["page_id"],
            "title": title,
            "body": body,
            "content_hash": digest,
            "source_created_at": row["created"],
            "source_updated_at": row["updated"],
        }
        doc = existing.get(row["entity_id"])
        if doc is None:
            doc = SearchDocument(kind=kind, entity_id=row["entity_id"], **fields)
            to_create.append(doc)
            changed.append(doc.id)
            continue
        moved = doc.project_id != row["project_id"] or doc.workspace_id != row["workspace_id"]
        text_changed = doc.content_hash != digest or not doc.has_vector
        if not text_changed and not force and not moved:
            continue
        for name, value in fields.items():
            setattr(doc, name, value)
        to_update.append(doc)
        if text_changed or force:
            changed.append(doc.id)
    with transaction.atomic():
        if to_create:
            # Another run may have written the same entity meanwhile: its row wins, and this one is skipped.
            SearchDocument.objects.bulk_create(to_create, ignore_conflicts=True)
        if to_update:
            SearchDocument.objects.bulk_update(
                to_update,
                [
                    "workspace_id",
                    "project_id",
                    "issue_id",
                    "comment_id",
                    "page_id",
                    "title",
                    "body",
                    "content_hash",
                    "source_created_at",
                    "source_updated_at",
                ],
            )
        if changed:
            SearchDocument.objects.filter(pk__in=changed).update(search_vector=search_vector_expression(config))
    unchanged = len(live) - len(to_create) - len(to_update)
    return {"indexed": len(to_create) + len(to_update), "unchanged": unchanged, "removed": removed}


def index_entity(kind: str, entity_id, *, force: bool = False) -> dict:
    """Index one work item, comment or page as it is now (or remove its row when it is gone)."""
    if kind not in SOURCES:
        raise ValueError(f"unknown search document kind {kind!r}")
    manager, to_rows = SOURCES[kind]
    rows = list(to_rows(manager.filter(pk=entity_id)))
    if not rows:
        # Deleted for good: its row went with it (foreign key), unless it never had one.
        removed, _ = SearchDocument.objects.filter(Q(kind=kind, entity_id=entity_id)).delete()
        return {"indexed": 0, "unchanged": 0, "removed": removed}
    return index_rows(kind, rows, force=force)
