# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""One run of a rule: the event that set it off, whether the conditions held, and what each action did.

`(rule, event_id)` is unique, so the same event never runs a rule twice however often it is delivered. Kept
`AUTOMATION_RUN_RETENTION_DAYS` (30) days.
"""

from django.conf import settings
from django.db import models

from plane.db.models import BaseModel

__all__ = ["AutomationRun", "RunStatus"]


class RunStatus(models.TextChoices):
    QUEUED = "queued", "Queued"
    RUNNING = "running", "Running"
    # The conditions did not hold: nothing was done.
    NOT_MATCHED = "not_matched", "Conditions not met"
    # The actions are done, but one left work going (an agent task) whose outcome is still to come.
    WAITING = "waiting", "Waiting for an agent"
    SUCCEEDED = "succeeded", "Succeeded"
    FAILED = "failed", "Failed"
    # Not run at all: loop protection, the rule switched off meanwhile, or its work item gone.
    SKIPPED = "skipped", "Skipped"


FINISHED_STATUSES = (RunStatus.NOT_MATCHED, RunStatus.SUCCEEDED, RunStatus.FAILED, RunStatus.SKIPPED)


class AutomationRun(BaseModel):
    rule = models.ForeignKey("automation.AutomationRule", on_delete=models.CASCADE, related_name="runs")
    workspace = models.ForeignKey("db.Workspace", on_delete=models.CASCADE, related_name="automation_runs")
    project = models.ForeignKey(
        "db.Project", on_delete=models.CASCADE, null=True, blank=True, related_name="automation_runs"
    )
    # The work item the run is about, if any. Kept when the work item is deleted, as the event still names it.
    issue = models.ForeignKey(
        "db.Issue", on_delete=models.SET_NULL, null=True, blank=True, related_name="automation_runs"
    )
    event_id = models.CharField(max_length=128)
    trigger_type = models.CharField(max_length=64)
    # The event as the rule saw it (`plane.automation.events`).
    event = models.JSONField(default=dict, blank=True)
    # The rule as it was when the event came: name, trigger, conditions and actions. The run follows this, so an edit
    # meanwhile (or a retry) never runs half of one version and half of another.
    definition = models.JSONField(default=dict, blank=True)
    # How many automation runs led to this one: 0 for a person's change, 1 for a change another rule made, ...
    depth = models.PositiveSmallIntegerField(default=0)
    # Who asked for a manual run.
    triggered_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True, related_name="+"
    )
    status = models.CharField(max_length=16, choices=RunStatus.choices, default=RunStatus.QUEUED)
    conditions_matched = models.BooleanField(null=True, blank=True)
    # Each comparison and whether it held (`conditions.evaluate`).
    condition_results = models.JSONField(default=list, blank=True)
    # `[{"index", "type", "status": "succeeded" | "failed" | "skipped", "detail", "error"}]`, in action order.
    action_results = models.JSONField(default=list, blank=True)
    error = models.TextField(blank=True, default="")
    attempts = models.PositiveSmallIntegerField(default=0)
    started_at = models.DateTimeField(null=True, blank=True)
    finished_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "automation_runs"
        ordering = ("-created_at",)
        constraints = [models.UniqueConstraint(fields=["rule", "event_id"], name="automation_run_once_per_event")]
        indexes = [
            models.Index(fields=["rule", "-created_at"], name="automation_run_rule_idx"),
            models.Index(fields=["created_at"], name="automation_run_created_idx"),
        ]

    @property
    def is_finished(self) -> bool:
        return self.status in FINISHED_STATUSES
