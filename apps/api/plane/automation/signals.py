# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Events that do not pass through `issue_activity`: a customer request being created."""

from django.db.models.signals import post_save
from django.dispatch import receiver

from plane.automation.events import queue_customer_request_event
from plane.nexus.models import CustomerRequest


@receiver(post_save, sender=CustomerRequest, dispatch_uid="automation_customer_request_created")
def customer_request_created(sender, instance, created, raw=False, **kwargs):
    if created and not raw:
        queue_customer_request_event(instance)
