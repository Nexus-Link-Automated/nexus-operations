# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""AI triage suggestions on an intake item: a label, a priority or a possible duplicate.

They are only suggestions: a person applies or dismisses each one, unless the channel the item came through has
`auto_apply_suggestions` on (labels and priority only; a duplicate is never decided automatically).
"""

from django.db import models

from plane.db.models import BaseModel

__all__ = ["IntakeSuggestion", "SuggestionKind", "SuggestionStatus"]


class SuggestionKind(models.TextChoices):
    LABEL = "label", "Label"
    PRIORITY = "priority", "Priority"
    DUPLICATE = "duplicate", "Possible duplicate"


class SuggestionStatus(models.TextChoices):
    OPEN = "open", "Open"
    APPLIED = "applied", "Applied"
    DISMISSED = "dismissed", "Dismissed"


class IntakeSuggestion(BaseModel):
    workspace = models.ForeignKey("db.Workspace", on_delete=models.CASCADE, related_name="intake_suggestions")
    project = models.ForeignKey("db.Project", on_delete=models.CASCADE, related_name="intake_suggestions")
    intake_issue = models.ForeignKey("db.IntakeIssue", on_delete=models.CASCADE, related_name="suggestions")
    issue = models.ForeignKey("db.Issue", on_delete=models.CASCADE, related_name="intake_suggestions")
    kind = models.CharField(max_length=16, choices=SuggestionKind.choices)
    label = models.ForeignKey("db.Label", on_delete=models.CASCADE, null=True, blank=True, related_name="+")
    priority = models.CharField(max_length=16, blank=True, default="")
    duplicate_of = models.ForeignKey("db.Issue", on_delete=models.CASCADE, null=True, blank=True, related_name="+")
    reason = models.TextField(blank=True, default="")
    status = models.CharField(max_length=16, choices=SuggestionStatus.choices, default=SuggestionStatus.OPEN)
    auto_applied = models.BooleanField(default=False)
    decided_by = models.ForeignKey("db.User", on_delete=models.SET_NULL, null=True, blank=True, related_name="+")
    decided_at = models.DateTimeField(null=True, blank=True)
    model = models.CharField(max_length=255, blank=True, default="")

    class Meta:
        db_table = "inbound_intake_suggestions"
        ordering = ("kind", "created_at")
        indexes = [models.Index(fields=["intake_issue", "status"], name="intake_suggestion_item_idx")]
