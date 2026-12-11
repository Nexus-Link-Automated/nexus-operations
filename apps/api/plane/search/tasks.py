# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Celery tasks for the search index."""

from celery import shared_task

from plane.search import backfill, indexing, vectors


@shared_task
def index_search_entity(kind, entity_id):
    """Write (or remove) the search row of one work item, comment or page, after a save (`indexing.schedule`)."""
    indexing.clear_pending(kind, entity_id)
    return indexing.index_entity(kind, entity_id)


@shared_task
def run_search_backfill(run_id):
    """A few batches of a backfill run, then the next few in a new task, until it is done."""
    if backfill.step(run_id):
        run_search_backfill.delay(run_id)


@shared_task
def embed_search_documents():
    """Every minute: embed documents whose text changed, when embeddings are on (`plane.search.vectors`)."""
    return vectors.embed_pending()
