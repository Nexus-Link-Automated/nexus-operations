# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""A person's dashboard layout in one workspace: which widgets, in what order, at what size, with which parameters.

There is no row until the person saves a layout; until then (and after a reset) they see `layout.DEFAULT_LAYOUT`.
"""

from django.conf import settings
from django.db import models
from django.db.models import Q

from plane.db.models import BaseModel

__all__ = ["DashboardLayout"]


class DashboardLayout(BaseModel):
    workspace = models.ForeignKey("db.Workspace", on_delete=models.CASCADE, related_name="dashboard_layouts")
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="dashboard_layouts")
    # [{"id": str, "widget": str, "size": "S"|"M"|"L", "params": {...}}], in display order; see layout.validate_layout.
    widgets = models.JSONField(default=list, blank=True)

    class Meta:
        db_table = "nexus_dashboard_layouts"
        ordering = ("-created_at",)
        constraints = [
            models.UniqueConstraint(
                fields=["workspace", "user"],
                condition=Q(deleted_at__isnull=True),
                name="nexus_dashboard_layout_one_per_user",
            )
        ]
