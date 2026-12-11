# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.apps import AppConfig


class SlaConfig(AppConfig):
    """SLA policies per workspace, timers on customer requests, and their warnings and breaches."""

    name = "plane.sla"
    label = "sla"
    default_auto_field = "django.db.models.BigAutoField"

    def ready(self):
        from plane.sla import signals  # noqa: F401  (connects the receivers)
        from plane.sla import triggers  # noqa: F401  (registers the automation triggers)
