# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Noticing that a work item synced from a GitHub issue was completed, so the GitHub issue gets closed.

`issue_activity` calls `queue_issue_close` once it has saved a run's activities. It imports nothing heavy (it is
imported by the activity task itself); the closing is `plane.coding.linkback.close_synced_issues`, in a task.
"""

import logging

from django.db import transaction

logger = logging.getLogger("plane.coding")

__all__ = ["queue_issue_close"]


def queue_issue_close(activities, issue_id) -> None:
    """When the work item moved into the completed group and is a synced GitHub issue, close that issue after commit.
    Never raises."""
    try:
        state_ids = [
            activity.new_identifier
            for activity in activities
            if activity.field == "state" and activity.verb == "updated" and activity.new_identifier
        ]
        if not state_ids or not issue_id:
            return
        from plane.coding.models import GitHubIssueLink
        from plane.db.models import State

        if not State.all_state_objects.filter(pk__in=state_ids, group="completed").exists():
            return
        if not GitHubIssueLink.objects.filter(issue_id=issue_id, closed_by_crm_at__isnull=True).exists():
            return

        def send():
            from plane.coding.tasks import close_github_issues

            close_github_issues.delay(str(issue_id))

        transaction.on_commit(send)
    except Exception:
        logger.exception("coding: could not queue closing the GitHub issue of %s", issue_id)
