# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""The search index: one row per work item, comment and page, holding only its text.

A row never decides who may see it. Every search joins the live work item, comment or page and the reader's project
memberships (`plane.search.scope`), so a row that is out of date can be missing a word, but can never show something
deleted, archived, made private or moved out of the reader's reach. Messages are not copied here: they are searched
where they live, through Nexus Messages' own index (`plane.chat.search`).

Embeddings, when an instance turns them on, live in a separate table created on demand
(`plane.search.vectors`): the `vector` type exists only where the pgvector extension does.
"""

import uuid

from django.contrib.postgres.indexes import GinIndex
from django.contrib.postgres.search import SearchVectorField
from django.db import models

__all__ = ["DocumentKind", "SearchDocument", "SearchBackfill", "BackfillStatus", "SearchEmbeddingUsage"]


class DocumentKind(models.TextChoices):
    WORK_ITEM = "work_item", "Work item"
    COMMENT = "comment", "Work item comment"
    PAGE = "page", "Page"


class SearchDocument(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    workspace = models.ForeignKey("db.Workspace", on_delete=models.CASCADE, related_name="+")
    kind = models.CharField(max_length=16, choices=DocumentKind.choices)
    # The work item, comment or page this row is the text of.
    entity_id = models.UUIDField()
    # Work items and comments: the item (and its project); comments also the comment; pages: the page. The joins
    # every search makes to check who may read the row.
    project = models.ForeignKey("db.Project", on_delete=models.CASCADE, null=True, blank=True, related_name="+")
    issue = models.ForeignKey("db.Issue", on_delete=models.CASCADE, null=True, blank=True, related_name="+")
    comment = models.ForeignKey("db.IssueComment", on_delete=models.CASCADE, null=True, blank=True, related_name="+")
    page = models.ForeignKey("db.Page", on_delete=models.CASCADE, null=True, blank=True, related_name="+")
    title = models.TextField(blank=True, default="")
    body = models.TextField(blank=True, default="")
    # Title (weight A) and body (weight B), each in the instance's text search configuration and in `simple`.
    search_vector = SearchVectorField(null=True)
    # SHA-256 of what was indexed: a save that changed nothing searchable is skipped, and so is its embedding.
    content_hash = models.CharField(max_length=64)
    # The content hash the stored embeddings were made from; differs from `content_hash` while they are stale.
    embedded_hash = models.CharField(max_length=64, null=True, blank=True)
    source_created_at = models.DateTimeField(null=True, blank=True)
    source_updated_at = models.DateTimeField(null=True, blank=True)
    indexed_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "search_documents"
        constraints = [models.UniqueConstraint(fields=["kind", "entity_id"], name="search_document_unique_entity")]
        # The GIN indexes (full text and title trigrams) are built in migration 0002, concurrently.
        indexes = [
            models.Index(fields=["workspace", "kind"], name="search_doc_workspace_kind"),
            GinIndex(fields=["search_vector"], name="search_doc_vector_idx"),
        ]


class BackfillStatus(models.TextChoices):
    QUEUED = "queued", "Queued"
    RUNNING = "running", "Running"
    DONE = "done", "Done"
    FAILED = "failed", "Failed"


class SearchBackfill(models.Model):
    """One run of the backfill: (re)indexes every work item, comment and page, in batches, newest run last."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    status = models.CharField(max_length=16, choices=BackfillStatus.choices, default=BackfillStatus.QUEUED)
    # Empty: every workspace.
    workspace = models.ForeignKey("db.Workspace", on_delete=models.CASCADE, null=True, blank=True, related_name="+")
    # Re-index rows whose content did not change too (after changing the text search configuration).
    rebuild = models.BooleanField(default=False)
    requested_by = models.ForeignKey("db.User", on_delete=models.SET_NULL, null=True, blank=True, related_name="+")
    # Where the run is: the kind it is on and the last id done, so a restarted worker carries on from there.
    cursor_kind = models.CharField(max_length=16, blank=True, default="")
    cursor_id = models.UUIDField(null=True, blank=True)
    # {kind: {"total": n, "done": n}}
    progress = models.JSONField(default=dict, blank=True)
    error = models.TextField(blank=True, default="")
    created_at = models.DateTimeField(auto_now_add=True)
    started_at = models.DateTimeField(null=True, blank=True)
    finished_at = models.DateTimeField(null=True, blank=True)
    heartbeat_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "search_backfills"
        ordering = ("-created_at",)


class SearchEmbeddingUsage(models.Model):
    """Tokens sent to the embeddings endpoint per UTC day: the daily cost guard counts against this."""

    day = models.DateField(primary_key=True)
    tokens = models.BigIntegerField(default=0)
    requests = models.IntegerField(default=0)
    failures = models.IntegerField(default=0)
    last_error = models.TextField(blank=True, default="")

    class Meta:
        db_table = "search_embedding_usage"
