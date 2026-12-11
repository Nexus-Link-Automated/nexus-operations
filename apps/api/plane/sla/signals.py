# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""A customer request saved (created, renamed, archived) brings its timer in step after commit. Links, property
values and deletions are made with bulk queries that send no signals: the reconcile pass notices those."""

from django.db.models.signals import post_save
from django.dispatch import receiver

from plane.nexus.models import CustomerRequest
from plane.utils.exception_logger import log_exception


@receiver(post_save, sender=CustomerRequest, dispatch_uid="sla_customer_request_saved")
def customer_request_saved(sender, instance, created, raw=False, **kwargs):
    if raw:
        return
    try:
        from plane.sla.services import queue_sync, workspace_has_policies

        if workspace_has_policies(instance.workspace_id):
            queue_sync(instance.pk)
    except Exception as error:
        log_exception(error)
