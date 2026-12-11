# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""What a contact is told about a request's progress: one of four portal statuses, never a state name.

A work item's state group maps to a portal status; an intake item that was declined or marked a duplicate is
"Closed". A request's status comes from all its linked work items:

- no work items yet: Received;
- every item Done or Closed: Done if any is Done, else Closed;
- any item In progress, or some finished and some not: In progress;
- otherwise (all still waiting): Received.

An archived request is Closed whatever its work items say.
"""

from collections import defaultdict

from django.db.models import Q

from plane.db.models import IntakeIssue
from plane.nexus.models import CustomerWorkItem

RECEIVED = "received"
IN_PROGRESS = "in_progress"
DONE = "done"
CLOSED = "closed"
PORTAL_STATUSES = (RECEIVED, IN_PROGRESS, DONE, CLOSED)

_GROUP_STATUS = {
    "triage": RECEIVED,
    "backlog": RECEIVED,
    "unstarted": RECEIVED,
    "started": IN_PROGRESS,
    "completed": DONE,
    "cancelled": CLOSED,
}
# IntakeIssue statuses: declined (-1) and duplicate (2) end the request's road.
_INTAKE_CLOSED = (-1, 2)


def item_status(state_group: str | None, intake_status: int | None = None) -> str:
    if intake_status in _INTAKE_CLOSED:
        return CLOSED
    return _GROUP_STATUS.get(state_group or "", RECEIVED)


def combine(statuses: list[str]) -> str:
    if not statuses:
        return RECEIVED
    finished = [s for s in statuses if s in (DONE, CLOSED)]
    if len(finished) == len(statuses):
        return DONE if DONE in finished else CLOSED
    if finished or IN_PROGRESS in statuses:
        return IN_PROGRESS
    return RECEIVED


def request_statuses(customer_requests) -> dict:
    """{request id: portal status} for the given requests, in three queries whatever their number."""
    requests = list(customer_requests)
    ids = [r.pk for r in requests]
    links = (
        CustomerWorkItem.objects.filter(customer_request_id__in=ids, issue__deleted_at__isnull=True)
        .filter(Q(issue__state__isnull=True) | Q(issue__state__deleted_at__isnull=True))
        .values_list("customer_request_id", "issue_id", "issue__state__group")
    )
    links = list(links)
    issue_ids = {issue_id for _, issue_id, _ in links}
    intake = dict(
        IntakeIssue.objects.filter(issue_id__in=issue_ids, deleted_at__isnull=True).values_list("issue_id", "status")
    )
    per_request = defaultdict(list)
    for request_id, issue_id, group in links:
        per_request[request_id].append(item_status(group, intake.get(issue_id)))
    return {r.pk: CLOSED if r.archived_at is not None else combine(per_request.get(r.pk, [])) for r in requests}


def request_status(customer_request) -> str:
    return request_statuses([customer_request])[customer_request.pk]
