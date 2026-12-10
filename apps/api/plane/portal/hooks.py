# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Where Plane's own code calls into the portal.

`queue_status_checks` runs in the `issue_activity` task after it saves a work item's activities, as
`plane.chat.project_feed` does: a state change or an intake decision on a work item linked to a portal customer's
request queues `check_portal_statuses`, which emails the contacts if the request's portal status changed.
"""

from django.db import transaction

from plane.utils.exception_logger import log_exception

_FIELDS = ("state", "intake")


def queue_status_checks(activities) -> None:
    """Never raises: a portal problem must not lose the activity."""
    try:
        issue_ids = {str(a.issue_id) for a in activities if a.issue_id and a.field in _FIELDS}
        if not issue_ids:
            return
        from plane.nexus.models import CustomerWorkItem

        linked = list(
            CustomerWorkItem.objects.filter(
                issue_id__in=issue_ids,
                customer_request__isnull=False,
                customer__portal_access__enabled=True,
                workspace__portal_settings__enabled=True,
            )
            .values_list("issue_id", flat=True)
            .distinct()
        )
        if not linked:
            return
        from plane.portal.tasks import check_portal_statuses

        ids = [str(pk) for pk in linked]

        def queue():
            # Runs at commit, outside this try when the caller holds a transaction: a broker error here must not
            # reach the code that changed the work item.
            try:
                check_portal_statuses.delay(ids)
            except Exception as error:
                log_exception(error)

        transaction.on_commit(queue)
    except Exception as error:
        log_exception(error)
