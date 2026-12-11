# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Optional embeddings for search, where the database has pgvector.

    python manage.py search_vectors status
    python manage.py search_vectors enable              # CREATE EXTENSION vector (needs the right) + the table
    python manage.py search_vectors enable --recreate   # a new vector size: drop the vectors and start again
    python manage.py search_vectors disable             # drop the embeddings table (the extension stays)

The vector size and the endpoint are set in God mode → Search. No migration ever needs pgvector.
"""

import json

from django.core.management.base import BaseCommand, CommandError
from django.db import connection

from plane.search import config as search_config
from plane.search import vectors


class Command(BaseCommand):
    help = "Set up or remove the optional embeddings table (pgvector) for search."

    def add_arguments(self, parser):
        parser.add_argument("action", choices=["status", "enable", "disable"])
        parser.add_argument("--recreate", action="store_true", help="Replace a table of another vector size.")
        parser.add_argument("--dimensions", type=int, help="The vector size (default: the one set in God mode).")

    def handle(self, *args, **options):
        action = options["action"]
        if action == "status":
            self.stdout.write(json.dumps(vectors.status(), indent=2, default=str))
            return
        if action == "disable":
            dropped = vectors.drop_table()
            self.stdout.write("Embeddings table dropped." if dropped else "There was no embeddings table.")
            return
        search_config.forget_probes()
        extension = search_config.vector_extension()
        if not extension["available"]:
            raise CommandError(
                "This PostgreSQL server does not have pgvector. Use an image that ships it (for example "
                "pgvector/pgvector:pg15) or install the extension's package, then run this again."
            )
        if not extension["installed"]:
            try:
                with connection.cursor() as cursor:
                    cursor.execute("CREATE EXTENSION IF NOT EXISTS vector")
            except Exception as exc:
                raise CommandError(
                    "Could not create the vector extension (a superuser or the database owner with the right to "
                    f"create it must run `CREATE EXTENSION vector;`): {exc}"
                ) from exc
            self.stdout.write("Created the vector extension.")
        dimensions = options["dimensions"] or search_config.embedding_settings().dimensions
        if not dimensions:
            raise CommandError("Set the vector size in God mode → Search first, or pass --dimensions.")
        try:
            outcome = vectors.ensure_table(dimensions, recreate=options["recreate"])
        except vectors.EmbeddingError as exc:
            raise CommandError(str(exc)) from exc
        self.stdout.write(self.style.SUCCESS(f"Embeddings table {outcome} (vector size {dimensions})."))
