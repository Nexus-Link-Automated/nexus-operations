# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Per-project coding settings: on or off, the repository, and which columns the outcomes move work items to.

A project without a row has coding jobs off. Each outcome column is a state of the same project; when one is unset
(or its state was deleted), the state with the default name is used, matched case-insensitively
(`plane.coding.columns.resolve_column`).

GitHub link-back (`plane.coding.linkback`): the state a merged pull request moves its work item to (`done_state`;
unset: the project's first state in the completed group), whether a failed CI run or a review asking for changes
starts a follow-up job, the limits on those, and issue sync.
"""

from django.db import models

from plane.db.models import BaseModel

__all__ = [
    "CI_RETRY_LIMIT_MAX",
    "DEFAULT_CI_RETRY_LIMIT",
    "DEFAULT_FOLLOW_UP_LIMIT",
    "FOLLOW_UP_LIMIT_MAX",
    "ProjectCodingSettings",
]

DEFAULT_CI_RETRY_LIMIT = 1
CI_RETRY_LIMIT_MAX = 5
DEFAULT_FOLLOW_UP_LIMIT = 3
FOLLOW_UP_LIMIT_MAX = 10


class ProjectCodingSettings(BaseModel):
    workspace = models.ForeignKey("db.Workspace", on_delete=models.CASCADE, related_name="coding_settings")
    project = models.OneToOneField("db.Project", on_delete=models.CASCADE, related_name="coding_settings")
    enabled = models.BooleanField(default=False)
    repo_url = models.CharField(max_length=500, blank=True, default="")
    default_branch = models.CharField(max_length=255, default="main")
    ready_state = models.ForeignKey("db.State", on_delete=models.SET_NULL, null=True, blank=True, related_name="+")
    failed_state = models.ForeignKey("db.State", on_delete=models.SET_NULL, null=True, blank=True, related_name="+")
    in_review_state = models.ForeignKey("db.State", on_delete=models.SET_NULL, null=True, blank=True, related_name="+")
    done_state = models.ForeignKey("db.State", on_delete=models.SET_NULL, null=True, blank=True, related_name="+")
    # A failed CI run on a job's pull request starts a "fix CI failure" follow-up job, at most `ci_retry_limit`
    # times per pull request.
    retry_on_ci_failure = models.BooleanField(default=False)
    ci_retry_limit = models.PositiveSmallIntegerField(default=DEFAULT_CI_RETRY_LIMIT)
    # A review asking for changes on a job's pull request starts a follow-up job with the review.
    follow_up_on_review = models.BooleanField(default=False)
    # At most this many follow-up jobs in one chain (CI and review together).
    follow_up_limit = models.PositiveSmallIntegerField(default=DEFAULT_FOLLOW_UP_LIMIT)
    # GitHub issues opened in the repository become intake work items; completing one closes the GitHub issue.
    issue_sync = models.BooleanField(default=False)
    # The latest thing issue sync could not do (a missing App permission, intake turned off), for the settings page;
    # cleared when it next works.
    issue_sync_error = models.CharField(max_length=500, blank=True, default="")
    issue_sync_error_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "coding_project_settings"

    @property
    def is_configured(self) -> bool:
        return self.enabled and bool(self.repo_url)

    def save(self, *args, **kwargs):
        self.workspace_id = self.project.workspace_id
        super().save(*args, **kwargs)
