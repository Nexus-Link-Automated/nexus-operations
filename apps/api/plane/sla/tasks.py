# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Celery tasks for SLA timers (`plane.sla.services` and `.escalation` do the work)."""

from celery import shared_task
from django.db import InterfaceError, OperationalError

from plane.sla import escalation, services


@shared_task(autoretry_for=(OperationalError, InterfaceError), retry_backoff=True, max_retries=3)
def sync_sla_request(request_id):
    """Bring one customer request's timer in step (`services.sync_request`)."""
    timer = services.sync_request(request_id)
    return str(timer.id) if timer is not None else None


@shared_task(autoretry_for=(OperationalError, InterfaceError), retry_backoff=True, max_retries=3)
def recompute_sla_timers(workspace_id, after=None):
    """After a policy changed: replay the workspace's open requests in batches, each batch queueing the next."""
    last = services.recompute_workspace(workspace_id, after=after)
    if last is not None:
        recompute_sla_timers.delay(workspace_id, after=last)
    return last


@shared_task
def check_sla_timers():
    """Every minute: warnings and breaches that came due (`services.check_due`), then the requests whose links or
    customer properties changed (`services.reconcile`)."""
    return {"events": services.check_due(), "synced": services.reconcile()}


@shared_task(autoretry_for=(OperationalError, InterfaceError), retry_backoff=True, max_retries=3)
def emit_sla_event(event_id):
    """The automation event and default escalation of one warning or breach."""
    escalation.emit(event_id)
