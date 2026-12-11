# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""An automation rule: one trigger, conditions, and the actions to run in order.

A rule belongs to a project, or to the whole workspace when `project` is null. Its trigger, conditions and actions are
JSON checked against the registries in `plane.automation.triggers`, `.conditions` and `.actions` when it is saved
(and again when it runs: a state or channel it names may be gone by then).
"""

from django.conf import settings
from django.db import models
from django.db.models import Q

from plane.db.models import BaseModel

__all__ = ["AutomationRule", "RuleScope"]

DEFAULT_MAX_RUNS_PER_HOUR = 60


class RuleScope(models.TextChoices):
    PROJECT = "project", "Project"
    WORKSPACE = "workspace", "Workspace"


class AutomationRule(BaseModel):
    workspace = models.ForeignKey("db.Workspace", on_delete=models.CASCADE, related_name="automation_rules")
    # Null: a workspace rule, which sees the events of every project in the workspace.
    project = models.ForeignKey(
        "db.Project", on_delete=models.CASCADE, null=True, blank=True, related_name="automation_rules"
    )
    name = models.CharField(max_length=255)
    description = models.TextField(blank=True, default="")
    enabled = models.BooleanField(default=True)

    trigger_type = models.CharField(max_length=64)
    trigger_config = models.JSONField(default=dict, blank=True)
    # `{"all": [...]}` or `{"any": [...]}`; each item a comparison or another group (`plane.automation.conditions`).
    conditions = models.JSONField(default=dict, blank=True)
    # `[{"type": ..., "config": {...}}]`, run in order (`plane.automation.actions`).
    actions = models.JSONField(default=list, blank=True)

    # Who the rule acts for where an action needs a person rather than the bot (a coding job runs on its owner's
    # machines). Set to whoever creates the rule.
    owner = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True, related_name="+"
    )
    # Events caused by the Automation bot (another rule's actions) are ignored unless this is set. A rule never sees
    # the events its own actions caused either way.
    run_on_automation_events = models.BooleanField(default=False)
    max_runs_per_hour = models.PositiveIntegerField(default=DEFAULT_MAX_RUNS_PER_HOUR)

    # Schedule trigger only: when the beat task next runs it (UTC), from `trigger_config` cron and timezone.
    next_run_at = models.DateTimeField(null=True, blank=True)
    last_run_at = models.DateTimeField(null=True, blank=True)
    # Events dropped because the rule hit `max_runs_per_hour`: how many and the last time.
    rate_limited_count = models.PositiveIntegerField(default=0)
    last_rate_limited_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "automation_rules"
        ordering = ("created_at",)
        indexes = [
            models.Index(fields=["workspace", "trigger_type"], name="automation_rule_ws_idx"),
            models.Index(fields=["project", "trigger_type"], name="automation_rule_proj_idx"),
            models.Index(
                fields=["next_run_at"],
                name="automation_rule_due_idx",
                condition=Q(trigger_type="schedule", enabled=True, deleted_at__isnull=True),
            ),
        ]

    def __str__(self):
        return self.name

    @property
    def scope(self) -> str:
        return RuleScope.PROJECT if self.project_id else RuleScope.WORKSPACE

    def save(self, *args, **kwargs):
        if self.project_id:
            self.workspace_id = self.project.workspace_id
        super().save(*args, **kwargs)
