# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.apps import AppConfig


class AutomationConfig(AppConfig):
    """Automation rules: when something happens to a work item (or on a schedule), check conditions, run actions."""

    name = "plane.automation"
    label = "automation"
    default_auto_field = "django.db.models.BigAutoField"

    def ready(self):
        from plane.automation import signals  # noqa: F401  (connects the receivers)
