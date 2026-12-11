# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""An agent session a run_agent_task action started (`plane.automation.agent_task`).

One row per action of a run: it holds what was asked (the agent, the prompt as rendered, the level, where the answer
goes), the agent bridge's session id of the current attempt, and how it ended. The run that started it is `waiting`
until every one of its agent tasks has ended. Deleted with the run (`AUTOMATION_RUN_RETENTION_DAYS`).
"""

from django.conf import settings
from django.db import models

from plane.db.models import BaseModel

__all__ = ["AgentTaskOutput", "AgentTaskStatus", "AutomationAgentTask"]


class AgentTaskStatus(models.TextChoices):
    # Waiting for the bridge to take it: the first try, or a retry after the bridge was busy or down.
    QUEUED = "queued", "Queued"
    # The bridge took it; the agent is working.
    RUNNING = "running", "Running"
    # The agent answered and the answer was posted.
    SUCCEEDED = "succeeded", "Succeeded"
    FAILED = "failed", "Failed"
    TIMED_OUT = "timed_out", "Timed out"


ACTIVE_STATUSES = (AgentTaskStatus.QUEUED, AgentTaskStatus.RUNNING)


class AgentTaskOutput(models.TextChoices):
    CHANNEL = "channel", "A Messages channel"
    OWNER_DM = "owner_dm", "A DM to the rule's owner"
    WORK_ITEM_COMMENT = "work_item_comment", "A comment on the run's work item"


class AutomationAgentTask(BaseModel):
    workspace = models.ForeignKey("db.Workspace", on_delete=models.CASCADE, related_name="automation_agent_tasks")
    project = models.ForeignKey(
        "db.Project", on_delete=models.CASCADE, null=True, blank=True, related_name="automation_agent_tasks"
    )
    rule = models.ForeignKey("automation.AutomationRule", on_delete=models.CASCADE, related_name="agent_tasks")
    run = models.ForeignKey("automation.AutomationRun", on_delete=models.CASCADE, related_name="agent_tasks")
    # Which action of the run it is (its entry in `run.action_results`).
    action_index = models.PositiveSmallIntegerField()
    # Whose rights the agent works with: the rule's owner when the run started.
    owner = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, related_name="+")
    agent = models.ForeignKey("license.AgentDefinition", on_delete=models.SET_NULL, null=True, related_name="+")
    agent_name = models.CharField(max_length=255, blank=True, default="")
    # The run's work item, if any (a comment goes there).
    issue = models.ForeignKey("db.Issue", on_delete=models.SET_NULL, null=True, blank=True, related_name="+")
    permission_level = models.CharField(max_length=16)
    output = models.CharField(max_length=32, choices=AgentTaskOutput.choices)
    channel = models.ForeignKey("chat.Channel", on_delete=models.SET_NULL, null=True, blank=True, related_name="+")
    # The whole prompt the agent is given, as rendered when the run started.
    prompt = models.TextField()
    max_seconds = models.PositiveIntegerField()

    status = models.CharField(max_length=16, choices=AgentTaskStatus.choices, default=AgentTaskStatus.QUEUED)
    # The bridge's run id of the current attempt (32 hex characters); its report names it. A retry gets a new one.
    session_id = models.CharField(max_length=32, null=True, blank=True, unique=True)
    attempts = models.PositiveSmallIntegerField(default=0)
    # When the next attempt to hand it to the bridge is due (a lost start is queued again after this).
    next_attempt_at = models.DateTimeField(null=True, blank=True)
    started_at = models.DateTimeField(null=True, blank=True)
    # Past this, a task the bridge never reported on is timed out.
    deadline_at = models.DateTimeField()
    finished_at = models.DateTimeField(null=True, blank=True)
    # `timeout`, `unavailable`, `busy`, `credentials`, `failed`, `owner`, `target`, `agent`, `budget`.
    error_code = models.CharField(max_length=32, blank=True, default="")
    error = models.TextField(blank=True, default="")
    # The titles of the tool calls refused because nobody could approve them.
    permission_requests = models.JSONField(default=list, blank=True)
    # Where the answer went: `message_id` / `comment_id`, `channel_id`, `url` (a path in the web app).
    output_ref = models.JSONField(default=dict, blank=True)

    class Meta:
        db_table = "automation_agent_tasks"
        ordering = ("-created_at",)
        indexes = [
            models.Index(fields=["workspace", "status"], name="automation_agent_ws_idx"),
            models.Index(fields=["rule", "status"], name="automation_agent_rule_idx"),
            models.Index(fields=["status", "deadline_at"], name="automation_agent_due_idx"),
        ]

    @property
    def is_active(self) -> bool:
        return self.status in ACTIVE_STATUSES
