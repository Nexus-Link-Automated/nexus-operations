# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

import django.contrib.postgres.indexes
from django.contrib.postgres.operations import AddIndexConcurrently
from django.db import migrations

TRIGRAM_INDEX = "search_doc_title_trgm_idx"


def _title_trigrams(apps, schema_editor):
    """Typo-tolerant titles, where pg_trgm can be had. Search works without it (`plane.search.config`).

    pg_trgm is a trusted extension (PostgreSQL 13+), so the database owner can create it; a role that may not is told
    so here, and nothing fails.
    """
    connection = schema_editor.connection
    with connection.cursor() as cursor:
        try:
            cursor.execute("CREATE EXTENSION IF NOT EXISTS pg_trgm")
        except Exception as exc:  # no right to create it: titles match without typos
            print(f"\n  search: pg_trgm is not available ({exc.__class__.__name__}); skipping the title trigram index")
            return
        cursor.execute(f"DROP INDEX CONCURRENTLY IF EXISTS {TRIGRAM_INDEX}")
        cursor.execute(f"CREATE INDEX CONCURRENTLY {TRIGRAM_INDEX} ON search_documents USING gin (title gin_trgm_ops)")


def _drop_title_trigrams(apps, schema_editor):
    # The extension stays: other things may use it.
    with schema_editor.connection.cursor() as cursor:
        cursor.execute(f"DROP INDEX CONCURRENTLY IF EXISTS {TRIGRAM_INDEX}")


class Migration(migrations.Migration):
    # Built concurrently, so the backfill and every save can keep writing while an index builds (and a re-run after
    # an interrupted build does not lock the table).
    atomic = False

    dependencies = [
        ("search", "0001_initial"),
    ]

    operations = [
        # An interrupted concurrent build leaves an INVALID index of this name behind; drop it so a retry works.
        migrations.RunSQL("DROP INDEX CONCURRENTLY IF EXISTS search_doc_vector_idx;", reverse_sql=migrations.RunSQL.noop),
        AddIndexConcurrently(
            model_name="searchdocument",
            index=django.contrib.postgres.indexes.GinIndex(fields=["search_vector"], name="search_doc_vector_idx"),
        ),
        migrations.RunPython(_title_trigrams, _drop_title_trigrams),
    ]
