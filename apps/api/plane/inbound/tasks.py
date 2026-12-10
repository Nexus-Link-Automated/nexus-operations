# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Celery tasks for inbound intake."""

from celery import shared_task

from plane.inbound import imap, triage


@shared_task
def poll_inbound_channels():
    """Every minute: hand each IMAP channel that is due a poll to its own task (claimed with SKIP LOCKED)."""
    due = imap.claim_due()
    for channel_id in due:
        poll_inbound_channel.delay(channel_id)
    return len(due)


@shared_task
def poll_inbound_channel(channel_id):
    """Read one mailbox under its lease; the channel's status records the outcome and any backoff."""
    result = imap.poll_channel(channel_id)
    return None if result is None else {"fetched": result.fetched, "handled": result.handled, **result.results}


@shared_task
def triage_intake_item(intake_issue_id, channel_id=None, force=False):
    """Ask the instance's AI provider for suggestions on a new intake item; nothing when none is configured."""
    rows = triage.triage(intake_issue_id, channel_id, force=force)
    return None if rows is None else len(rows)
