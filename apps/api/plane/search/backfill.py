# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Indexing everything that already exists: work items, then comments, then pages, a batch at a time.

A run (`SearchBackfill`) keeps its place (`cursor_kind`, `cursor_id`), so the Celery task works through
`SEARCH_BACKFILL_BATCHES_PER_TASK` batches and queues itself again, and a run whose worker died carries on from its
last batch when started again. Unchanged rows are skipped (`content_hash`) unless the run is a rebuild. Only one run
is active at a time.
"""

from django.conf import settings
from django.utils import timezone

from plane.search.indexing import SOURCES, index_rows
from plane.search.models import BackfillStatus, DocumentKind, SearchBackfill

ORDER = (DocumentKind.WORK_ITEM, DocumentKind.COMMENT, DocumentKind.PAGE)
# A run that has not moved for this long is taken to have lost its worker, and may be started again.
STALE_AFTER = timezone.timedelta(minutes=15)


def _int_setting(name, default):
    try:
        return max(1, int(getattr(settings, name, default)))
    except (TypeError, ValueError):
        return default


def batch_size() -> int:
    return _int_setting("SEARCH_BACKFILL_BATCH_SIZE", 200)


def active_run():
    return SearchBackfill.objects.filter(status__in=[BackfillStatus.QUEUED, BackfillStatus.RUNNING]).first()


def is_stale(run) -> bool:
    moved = run.heartbeat_at or run.started_at or run.created_at
    return moved < timezone.now() - STALE_AFTER


def _source(kind, run):
    manager, to_rows = SOURCES[kind]
    queryset = manager.all()
    if run.workspace_id:
        queryset = queryset.filter(workspace_id=run.workspace_id)
    return queryset, to_rows


def totals(run) -> dict:
    return {kind: {"total": _source(kind, run)[0].count(), "done": 0} for kind in ORDER}


def start(*, workspace=None, rebuild=False, requested_by=None) -> tuple[SearchBackfill, bool]:
    """(run, created). An active run is returned as it is, unless it has gone stale."""
    run = active_run()
    if run is not None and not is_stale(run):
        return run, False
    if run is not None:
        run.status = BackfillStatus.FAILED
        run.error = "Stopped: its worker went away. A new run took over."
        run.finished_at = timezone.now()
        run.save(update_fields=["status", "error", "finished_at"])
    run = SearchBackfill.objects.create(workspace=workspace, rebuild=rebuild, requested_by=requested_by)
    run.progress = totals(run)
    run.save(update_fields=["progress"])
    return run, True


def step(run_id, max_batches=None) -> bool:
    """Index up to `max_batches` batches of the run. True when there is more to do."""
    run = SearchBackfill.objects.filter(pk=run_id).first()
    if run is None or run.status in (BackfillStatus.DONE, BackfillStatus.FAILED):
        return False
    max_batches = max_batches or _int_setting("SEARCH_BACKFILL_BATCHES_PER_TASK", 20)
    now = timezone.now()
    if run.status == BackfillStatus.QUEUED:
        run.status, run.started_at = BackfillStatus.RUNNING, now
    size = batch_size()
    try:
        for _ in range(max_batches):
            kind = run.cursor_kind or ORDER[0]
            queryset, to_rows = _source(kind, run)
            if run.cursor_id:
                queryset = queryset.filter(pk__gt=run.cursor_id)
            batch = list(queryset.order_by("pk").values_list("pk", flat=True)[:size])
            if batch:
                index_rows(kind, to_rows(queryset.filter(pk__in=batch)), force=run.rebuild)
                progress = run.progress.setdefault(kind, {"total": 0, "done": 0})
                progress["done"] = progress.get("done", 0) + len(batch)
                progress["total"] = max(progress.get("total", 0), progress["done"])
                run.cursor_kind, run.cursor_id = kind, batch[-1]
            if len(batch) < size:
                following = ORDER.index(kind) + 1
                if following >= len(ORDER):
                    run.status, run.finished_at = BackfillStatus.DONE, timezone.now()
                    break
                run.cursor_kind, run.cursor_id = ORDER[following], None
            run.heartbeat_at = timezone.now()
            run.save()
    except Exception as exc:
        run.status, run.finished_at = BackfillStatus.FAILED, timezone.now()
        run.error = f"{exc.__class__.__name__}: {exc}"[:2000]
        run.save()
        raise
    run.heartbeat_at = timezone.now()
    run.save()
    return run.status == BackfillStatus.RUNNING


def run_to_end(run_id, on_progress=None) -> SearchBackfill:
    """Run the whole backfill in this process (the management command without `--queue`)."""
    while step(run_id):
        if on_progress:
            on_progress(SearchBackfill.objects.get(pk=run_id))
    return SearchBackfill.objects.get(pk=run_id)


def describe(run) -> dict | None:
    if run is None:
        return None
    return {
        "id": str(run.id),
        "status": run.status,
        "workspace": run.workspace.slug if run.workspace_id else None,
        "rebuild": run.rebuild,
        "progress": run.progress,
        "error": run.error,
        "created_at": run.created_at,
        "started_at": run.started_at,
        "finished_at": run.finished_at,
        "requested_by": run.requested_by.email if run.requested_by_id else None,
    }
