# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.apps import AppConfig


class DashboardsConfig(AppConfig):
    """Workspace dashboards: widgets that aggregate work items, time logs, customers and coding jobs server-side."""

    name = "plane.dashboards"
    label = "dashboards"
    default_auto_field = "django.db.models.BigAutoField"
