# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

# Python imports
import os
import logging
from datetime import timedelta

# Third party imports
from celery import Celery
from pythonjsonlogger.json import JsonFormatter
from celery.signals import after_setup_logger, after_setup_task_logger
from celery.schedules import crontab, schedule

# Module imports
from plane.settings.redis import redis_instance

# Set the default Django settings module for the 'celery' program.
os.environ.setdefault("DJANGO_SETTINGS_MODULE", "plane.settings.production")

ri = redis_instance()


# Configurable metrics push interval (in minutes)
# Default: 360 (6 hours), set to 5 for development/testing
def _get_metrics_push_interval_minutes() -> int:
    raw = os.environ.get("METRICS_PUSH_INTERVAL_MINUTES", "360")
    try:
        value = int(raw)
        # Cap at 10,000,000 minutes to prevent timedelta(minutes=...) OverflowError
        # on arbitrarily large inputs while still allowing multi-year intervals.
        return value if 0 < value <= 10_000_000 else 360
    except (ValueError, OverflowError):
        return 360


METRICS_PUSH_INTERVAL_MINUTES = _get_metrics_push_interval_minutes()

app = Celery("plane")

# Using a string here means the worker will not have to
# pickle the object when using Windows.
app.config_from_object("django.conf:settings", namespace="CELERY")

app.conf.beat_schedule = {
    # Intra day recurring jobs
    "check-every-five-minutes-to-send-email-notifications": {
        "task": "plane.bgtasks.email_notification_task.stack_email_notification",
        "schedule": crontab(minute="*/5"),  # Every 5 minutes
    },
    "check-every-five-minutes-to-send-chat-mention-digests": {
        "task": "plane.chat.digest.send_mention_digests",
        "schedule": crontab(minute="*/5"),  # Every 5 minutes
    },
    "check-every-five-minutes-to-send-portal-notices": {
        "task": "plane.portal.tasks.send_portal_notices",
        "schedule": crontab(minute="*/5"),  # Every 5 minutes
    },
    "check-every-five-minutes-to-unsnooze-intake-issues": {
        "task": "plane.bgtasks.issue_automation_task.unsnooze_expired_intake_issues",
        "schedule": crontab(minute="*/5"),  # Every 5 minutes
    },
    "push-instance-metrics": {
        "task": "plane.license.bgtasks.telemetry_metrics.push_instance_metrics",
        "schedule": schedule(run_every=timedelta(minutes=METRICS_PUSH_INTERVAL_MINUTES)),
    },
    # Occurs once every day
    "check-every-day-to-delete-hard-delete": {
        "task": "plane.bgtasks.deletion_task.hard_delete",
        "schedule": crontab(hour=0, minute=0),  # UTC 00:00
    },
    "check-every-day-to-archive-and-close": {
        "task": "plane.bgtasks.issue_automation_task.archive_and_close_old_issues",
        "schedule": crontab(hour=1, minute=0),  # UTC 01:00
    },
    "check-every-day-to-delete_exporter_history": {
        "task": "plane.bgtasks.exporter_expired_task.delete_old_s3_link",
        "schedule": crontab(hour=1, minute=30),  # UTC 01:30
    },
    "check-every-day-to-delete-file-asset": {
        "task": "plane.bgtasks.file_asset_task.delete_unuploaded_file_asset",
        "schedule": crontab(hour=2, minute=0),  # UTC 02:00
    },
    "check-every-day-to-delete-expired-portal-sessions": {
        "task": "plane.portal.tasks.delete_expired_portal_logins",
        "schedule": crontab(hour=2, minute=15),  # UTC 02:15
    },
    "check-every-day-to-delete-api-logs": {
        "task": "plane.bgtasks.cleanup_task.delete_api_logs",
        "schedule": crontab(hour=2, minute=30),  # UTC 02:30
    },
    "check-every-day-to-delete-email-notification-logs": {
        "task": "plane.bgtasks.cleanup_task.delete_email_notification_logs",
        "schedule": crontab(hour=2, minute=45),  # UTC 02:45
    },
    "check-every-day-to-delete-page-versions": {
        "task": "plane.bgtasks.cleanup_task.delete_page_versions",
        "schedule": crontab(hour=3, minute=0),  # UTC 03:00
    },
    "check-every-day-to-delete-issue-description-versions": {
        "task": "plane.bgtasks.cleanup_task.delete_issue_description_versions",
        "schedule": crontab(hour=3, minute=15),  # UTC 03:15
    },
    "check-every-day-to-delete-webhook-logs": {
        "task": "plane.bgtasks.cleanup_task.delete_webhook_logs",
        "schedule": crontab(hour=3, minute=30),  # UTC 03:30
    },
    "check-every-day-to-delete-exporter-history": {
        "task": "plane.bgtasks.exporter_expired_task.delete_old_s3_link",
        "schedule": crontab(hour=3, minute=45),  # UTC 03:45
    },
    "check-every-day-to-purge-chat-messages": {
        "task": "plane.chat.retention.purge_chat_data",
        "schedule": crontab(hour=4, minute=0),  # UTC 04:00
    },
    "check-every-hour-to-delete-expired-chat-exports": {
        "task": "plane.chat.export.delete_expired_exports",
        "schedule": crontab(minute=40),  # Every hour at :40
    },
    "check-every-hour-to-delete-expired-agent-session-tokens": {
        "task": "plane.bgtasks.cleanup_task.delete_expired_agent_session_tokens",
        "schedule": crontab(minute=20),  # Every hour at :20
    },
    "check-every-minute-to-expire-coding-jobs": {
        "task": "plane.coding.tasks.expire_coding_jobs",
        "schedule": crontab(),  # Every minute
    },
    "check-every-minute-to-run-scheduled-automations": {
        "task": "plane.automation.tasks.run_scheduled_automations",
        "schedule": crontab(),  # Every minute
    },
    "purge-old-automation-runs": {
        "task": "plane.automation.tasks.purge_automation_runs",
        "schedule": crontab(hour=4, minute=50),  # Daily at 04:50 UTC
    },
    "check-every-minute-for-sla-warnings-and-breaches": {
        "task": "plane.sla.tasks.check_sla_timers",
        "schedule": crontab(),  # Every minute
    },
    "check-every-minute-to-poll-inbound-mailboxes": {
        "task": "plane.inbound.tasks.poll_inbound_channels",
        "schedule": crontab(),  # Every minute; each channel has its own interval
    },
    "check-every-minute-to-embed-search-documents": {
        "task": "plane.search.tasks.embed_search_documents",
        "schedule": crontab(),  # Every minute; returns at once unless embeddings are on
    },
    "purge-old-coding-history": {
        "task": "plane.coding.tasks.purge_coding_history",
        "schedule": crontab(hour=4, minute=40),  # Daily at 04:40 UTC
    },
}


# Setup logging
@after_setup_logger.connect
def setup_loggers(logger, *args, **kwargs):
    formatter = JsonFormatter('"%(levelname)s %(asctime)s %(module)s %(name)s %(message)s')
    handler = logging.StreamHandler()
    handler.setFormatter(fmt=formatter)
    logger.addHandler(handler)


@after_setup_task_logger.connect
def setup_task_loggers(logger, *args, **kwargs):
    formatter = JsonFormatter('"%(levelname)s %(asctime)s %(module)s %(name)s %(message)s')
    handler = logging.StreamHandler()
    handler.setFormatter(fmt=formatter)
    logger.addHandler(handler)


# Load task modules from all registered Django app configs.
app.autodiscover_tasks()

app.conf.beat_scheduler = "django_celery_beat.schedulers.DatabaseScheduler"
