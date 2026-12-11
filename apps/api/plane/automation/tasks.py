# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Celery tasks for automation rules (`plane.automation.engine` does the work)."""

import logging

from celery import shared_task
from celery.exceptions import SoftTimeLimitExceeded
from django.db import InterfaceError, OperationalError

from plane.automation import agent_task, engine
from plane.utils.exception_logger import log_exception

logger = logging.getLogger(__name__)

# A run's actions together: a webhook waits at most 10 seconds, everything else is a few queries.
RUN_SOFT_TIME_LIMIT = 120
RUN_TIME_LIMIT = 150


@shared_task(autoretry_for=(OperationalError, InterfaceError), retry_backoff=True, max_retries=3)
def dispatch_automation_event(event):
    """Record a run for each rule the event sets off and queue them (`engine.dispatch`)."""
    return engine.dispatch_and_queue(event)


@shared_task(bind=True, soft_time_limit=RUN_SOFT_TIME_LIMIT, time_limit=RUN_TIME_LIMIT, max_retries=engine.MAX_ATTEMPTS)
def execute_automation_run(self, run_id):
    """Carry out one run. Retried with a growing delay when an action may succeed later (a webhook's receiver down)
    or the database blinked; the actions that already succeeded are not repeated."""
    try:
        run = engine.execute(run_id)
        return run.status if run is not None else None
    except engine.RetryLater as retry:
        raise self.retry(countdown=retry.countdown)
    except (OperationalError, InterfaceError) as error:
        if self.request.retries >= self.max_retries:
            engine.fail_timed_out(run_id, "The database was unavailable; the run gave up.")
            return None
        # Left RUNNING, the retry would take the run for a duplicate delivery and leave it to the lost-run recovery.
        engine.release(run_id)
        raise self.retry(exc=error, countdown=30 * (2**self.request.retries))
    except SoftTimeLimitExceeded:
        engine.fail_timed_out(run_id)
        return None
    except Exception as error:
        log_exception(error)
        engine.fail_timed_out(run_id, "The run failed unexpectedly.")
        return None


@shared_task
def run_scheduled_automations():
    """Every minute: run the schedule rules that are due (`engine.run_due_schedules`), queue again any run whose task
    was lost (`engine.recover_stale_runs`), and time out agent tasks the bridge never reported on
    (`agent_task.expire_agent_tasks`)."""
    count = engine.run_due_schedules() + engine.recover_stale_runs()
    try:
        count += agent_task.expire_agent_tasks()
    except Exception as error:
        log_exception(error)
    return count


@shared_task(autoretry_for=(OperationalError, InterfaceError), retry_backoff=True, max_retries=3)
def start_agent_task(task_id):
    """Hand a run_agent_task's session to the agent bridge (`agent_task.start`). A busy or unreachable bridge is tried
    again later by the task itself, with growing delays, up to `agent_task.START_ATTEMPTS` times."""
    return agent_task.start(task_id)


@shared_task
def purge_automation_runs():
    """Daily: run logs older than `AUTOMATION_RUN_RETENTION_DAYS` (30)."""
    return engine.purge_runs()
