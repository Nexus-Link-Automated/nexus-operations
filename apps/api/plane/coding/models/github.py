# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""What the CRM keeps from the GitHub App's webhook (`plane.coding.linkback`).

- `GitHubDelivery`: one row per delivery GitHub sent (its `X-GitHub-Delivery` id is unique, so a delivery sent twice
  is handled once), with what came of it. Kept `GITHUB_WEBHOOK_DELIVERY_RETENTION_DAYS` (14); the payload only until
  the delivery has been handled.
- `GitHubHandledEvent`: the things that must never be acted on twice whichever delivery brings them (one check run
  failure per head commit, one review, one merge). Kept `GITHUB_WEBHOOK_HANDLED_RETENTION_DAYS` (90).
- `GitHubIssueLink`: a GitHub issue that issue sync turned into an intake work item, so closing either side can
  reach the other.
"""

from django.db import models

from plane.db.models import BaseModel

__all__ = ["DeliveryStatus", "GitHubDelivery", "GitHubHandledEvent", "GitHubIssueLink"]


class DeliveryStatus(models.TextChoices):
    QUEUED = "queued", "Queued"
    PROCESSED = "processed", "Processed"
    IGNORED = "ignored", "Ignored"
    FAILED = "failed", "Failed"


class GitHubDelivery(BaseModel):
    delivery_id = models.CharField(max_length=64, unique=True)
    event = models.CharField(max_length=64)
    action = models.CharField(max_length=64, blank=True, default="")
    # `owner/name`, lowercased.
    repo = models.CharField(max_length=255, blank=True, default="", db_index=True)
    status = models.CharField(max_length=16, choices=DeliveryStatus.choices, default=DeliveryStatus.QUEUED)
    # What came of it, in a sentence that names no work item (the readout is shown per project).
    result = models.CharField(max_length=500, blank=True, default="")
    # The project the delivery acted on, if any (the latest one when several).
    project = models.ForeignKey("db.Project", on_delete=models.SET_NULL, null=True, blank=True, related_name="+")
    # The payload while the delivery waits to be handled; emptied once it has been.
    payload = models.JSONField(default=dict, blank=True)
    processed_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "coding_github_deliveries"
        ordering = ("-created_at",)
        indexes = [
            models.Index(fields=["repo", "-created_at"], name="coding_gh_delivery_repo_time"),
            models.Index(fields=["project", "-created_at"], name="coding_gh_delivery_proj_time"),
        ]


class GitHubHandledEvent(BaseModel):
    # e.g. `checks:<repo>:<head sha>`, `review:<repo>:<review id>`, `merged:<repo>:<number>`.
    key = models.CharField(max_length=255, unique=True)
    delivery_id = models.CharField(max_length=64, blank=True, default="")

    class Meta:
        db_table = "coding_github_handled_events"


class GitHubIssueLink(BaseModel):
    workspace = models.ForeignKey("db.Workspace", on_delete=models.CASCADE, related_name="+")
    project = models.ForeignKey("db.Project", on_delete=models.CASCADE, related_name="+")
    issue = models.ForeignKey("db.Issue", on_delete=models.CASCADE, related_name="github_issue_links")
    repo = models.CharField(max_length=255)
    number = models.PositiveIntegerField()
    url = models.URLField(max_length=500)
    # Set when the CRM closed the GitHub issue because the work item was completed.
    closed_by_crm_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "coding_github_issue_links"
        constraints = [
            models.UniqueConstraint(fields=["project", "repo", "number"], name="coding_gh_issue_link_unique"),
        ]

    def save(self, *args, **kwargs):
        self.workspace_id = self.project.workspace_id
        super().save(*args, **kwargs)
