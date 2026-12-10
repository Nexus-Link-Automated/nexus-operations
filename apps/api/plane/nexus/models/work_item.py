# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Models for the work_item feature group. See plane/nexus/README.md.

Archive, dependencies, relates_to/duplicate, intake status and the PQL list
live on CE's own tables. Time tracking, and relations typed by a workspace
relation definition (plane.nexus WorkItemRelationDefinition), need new ones.
"""

from django.conf import settings
from django.db import models
from django.db.models import Q
from django.db.models.functions import Cast, Now
from django.utils import timezone

from plane.db.models import ProjectBaseModel

__all__ = ["WorkItemWorkLog", "WorkItemCustomRelation"]


def today():
    return timezone.now().date()


class WorkItemWorkLog(ProjectBaseModel):
    """Time logged against a work item. duration is in minutes; logged_on is the day the work was done, which the
    person logging chooses (today by default), so reports group by it rather than by when the row was written."""

    issue = models.ForeignKey("db.Issue", on_delete=models.CASCADE, related_name="nexus_work_logs")
    description = models.TextField(blank=True, default="")
    duration = models.PositiveIntegerField()
    # The database default serves writers that predate the column (an API still running the old code while the
    # migration has already run), which would otherwise fail on the NOT NULL column.
    logged_on = models.DateField(default=today, db_default=Cast(Now(), models.DateField()))
    logged_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, related_name="nexus_work_logs"
    )

    class Meta:
        db_table = "nexus_work_logs"
        ordering = ("-logged_on", "-created_at")
        indexes = [
            models.Index(fields=["project", "issue"], name="nexus_worklog_project_issue"),
            models.Index(fields=["project", "logged_on"], name="nexus_worklog_project_day"),
            models.Index(fields=["logged_by", "logged_on"], name="nexus_worklog_logger_day"),
        ]


class WorkItemCustomRelation(ProjectBaseModel):
    """`issue` <definition.outward> `related_issue`; seen from `related_issue` it reads <definition.inward>."""

    definition = models.ForeignKey(
        "nexus.WorkItemRelationDefinition", on_delete=models.CASCADE, related_name="work_item_relations"
    )
    issue = models.ForeignKey("db.Issue", on_delete=models.CASCADE, related_name="nexus_custom_relations")
    related_issue = models.ForeignKey(
        "db.Issue", on_delete=models.CASCADE, related_name="nexus_custom_related_relations"
    )

    class Meta:
        db_table = "nexus_work_item_custom_relations"
        ordering = ("-created_at",)
        constraints = [
            models.UniqueConstraint(
                fields=["definition", "issue", "related_issue"],
                condition=Q(deleted_at__isnull=True),
                name="nexus_wi_custom_relation_unique",
            )
        ]
