# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Index every work item, comment and page that already exists (after deploying search, or a configuration change).

python manage.py search_backfill                 # all workspaces, in this process, with progress
python manage.py search_backfill --queue         # hand it to Celery and return
python manage.py search_backfill --workspace acme
python manage.py search_backfill --rebuild       # rewrite unchanged rows too (after changing SEARCH_TEXT_CONFIG)
python manage.py search_backfill --status
"""

from django.core.management.base import BaseCommand, CommandError

from plane.db.models import Workspace
from plane.search import backfill
from plane.search.models import BackfillStatus


def _progress(run):
    parts = [f"{kind}: {value.get('done', 0)}/{value.get('total', 0)}" for kind, value in (run.progress or {}).items()]
    return ", ".join(parts)


class Command(BaseCommand):
    help = "Index existing work items, comments and pages for search."

    def add_arguments(self, parser):
        parser.add_argument("--workspace", help="Only this workspace (slug).")
        parser.add_argument("--rebuild", action="store_true", help="Rewrite rows whose text did not change too.")
        parser.add_argument("--queue", action="store_true", help="Run it in Celery instead of in this process.")
        parser.add_argument("--status", action="store_true", help="Show the latest run and exit.")

    def handle(self, *args, **options):
        if options["status"]:
            run = backfill.active_run() or backfill.SearchBackfill.objects.first()
            if run is None:
                self.stdout.write("No backfill has run yet.")
                return
            self.stdout.write(f"{run.id} {run.status} {_progress(run)} {run.error}".strip())
            return
        workspace = None
        if options["workspace"]:
            workspace = Workspace.objects.filter(slug=options["workspace"]).first()
            if workspace is None:
                raise CommandError(f"No workspace {options['workspace']!r}.")
        run, created = backfill.start(workspace=workspace, rebuild=options["rebuild"])
        if not created:
            raise CommandError(f"A backfill is already running ({run.id}, {run.status}): {_progress(run)}")
        if options["queue"]:
            from plane.search.tasks import run_search_backfill

            run_search_backfill.delay(str(run.id))
            self.stdout.write(f"Queued backfill {run.id}.")
            return
        run = backfill.run_to_end(run.id, on_progress=lambda current: self.stdout.write(_progress(current)))
        if run.status != BackfillStatus.DONE:
            raise CommandError(f"Backfill {run.id} ended {run.status}: {run.error}")
        self.stdout.write(self.style.SUCCESS(f"Backfill {run.id} done: {_progress(run)}"))
