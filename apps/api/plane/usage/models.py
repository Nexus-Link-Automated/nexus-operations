# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Usage records, the instance's price table and a workspace's monthly caps.

A `UsageRecord` is one coding job or one agent turn: who ran it (a person or a bot member), where, with which agent
and model, the tokens the agent's adapter reported (none when it reports nothing: `tokens_reported` is false), how
long it took, and its estimated cost. The cost is priced once, from the `UsagePrice` of its model when the record gets
its tokens; a record whose model has no price yet has no cost until an instance admin sets one
(`plane.usage.tasks.price_unpriced_usage`). Prices start empty on purpose: the CRM never guesses one.

A coding job's record is made when the job starts (so job counts are exact, and two starts racing at a cap are
serialised on the cap rows), and gets its tokens with the machine's result. An agent turn's record is made when the
turn ends.
"""

from django.conf import settings
from django.db import models
from django.db.models import Q

from plane.db.models import BaseModel

__all__ = ["CapScope", "UsageCap", "UsageKind", "UsagePrice", "UsageRecord", "UsageSource"]


class UsageKind(models.TextChoices):
    CODING_JOB = "coding_job", "Coding job"
    AGENT_TURN = "agent_turn", "Agent turn"


class UsageSource(models.TextChoices):
    CODING_JOB = "coding_job", "Coding job"
    AGENT_CHANNEL = "agent_channel", "Agent mention in a channel"
    AGENT_DM = "agent_dm", "Agent DM"
    AGENTS_PAGE = "agents_page", "Agents page chat"


class UsageRecord(BaseModel):
    workspace = models.ForeignKey("db.Workspace", on_delete=models.CASCADE, related_name="usage_records")
    project = models.ForeignKey(
        "db.Project", on_delete=models.SET_NULL, null=True, blank=True, related_name="usage_records"
    )
    # Who ran it: a person or a bot member. Kept (null) when the user is deleted, so workspace totals stay right.
    member = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True, related_name="usage_records"
    )
    kind = models.CharField(max_length=20, choices=UsageKind.choices)
    source = models.CharField(max_length=20, choices=UsageSource.choices)
    # The adapter (`codex`, `claude`, `gemini`, `deepseek`, ...), and the agent's name as people know it.
    agent = models.CharField(max_length=32, blank=True, default="")
    agent_name = models.CharField(max_length=255, blank=True, default="")
    # The instance agent (`AgentDefinition`) for an agent turn; kept as an id, the definition may be deleted.
    agent_id = models.UUIDField(null=True, blank=True)
    model = models.CharField(max_length=120, blank=True, default="")
    coding_job = models.OneToOneField(
        "coding.CodingJob", on_delete=models.SET_NULL, null=True, blank=True, related_name="usage"
    )
    # Tokens: `input_tokens` counts all input, cached included; the cached ones are a part of it.
    tokens_reported = models.BooleanField(default=False)
    input_tokens = models.BigIntegerField(default=0)
    output_tokens = models.BigIntegerField(default=0)
    cached_read_tokens = models.BigIntegerField(default=0)
    cached_write_tokens = models.BigIntegerField(default=0)
    duration_ms = models.BigIntegerField(null=True, blank=True)
    turns = models.PositiveIntegerField(default=0)
    # Estimated, in US dollars, from the price table when the record got its tokens. Null: not priced.
    cost_usd = models.DecimalField(max_digits=16, decimal_places=6, null=True, blank=True)
    # When it started: the month it counts in (in the workspace's time zone).
    started_at = models.DateTimeField()
    finished_at = models.DateTimeField(null=True, blank=True)
    # The reporter's id for this turn (the agent bridge's agents-page reports): a report sent again with the same id
    # is the same turn and records nothing more. Null for coding jobs (their 1:1 job is the key) and older bridges.
    report_id = models.CharField(max_length=64, null=True, blank=True)

    class Meta:
        db_table = "usage_records"
        ordering = ("-started_at",)
        indexes = [
            models.Index(fields=["workspace", "started_at"], name="usage_record_ws_started"),
            models.Index(fields=["workspace", "member", "started_at"], name="usage_record_ws_member"),
            models.Index(fields=["model"], name="usage_record_model", condition=Q(cost_usd__isnull=True)),
        ]
        constraints = [
            models.UniqueConstraint(
                fields=["workspace", "report_id"],
                condition=Q(report_id__isnull=False),
                name="usage_record_one_per_report",
            )
        ]

    @property
    def tokens(self) -> int:
        return self.input_tokens + self.output_tokens


class UsagePrice(BaseModel):
    """What one model costs, per million tokens, in US dollars. Set by instance admins (God mode → Usage prices)."""

    # The model id exactly as the agents report it (`claude-opus-5-5`, `gpt-5.2-codex`, ...), lower case.
    model = models.CharField(max_length=120)
    input_per_million = models.DecimalField(max_digits=12, decimal_places=6, null=True, blank=True)
    # Cache reads; empty: priced as input.
    cached_input_per_million = models.DecimalField(max_digits=12, decimal_places=6, null=True, blank=True)
    output_per_million = models.DecimalField(max_digits=12, decimal_places=6, null=True, blank=True)

    class Meta:
        db_table = "usage_prices"
        ordering = ("model",)
        constraints = [
            models.UniqueConstraint(fields=["model"], condition=Q(deleted_at__isnull=True), name="usage_price_model")
        ]

    @property
    def is_complete(self) -> bool:
        return self.input_per_million is not None and self.output_per_million is not None


class CapScope(models.TextChoices):
    # Everything the workspace uses in a month, together.
    WORKSPACE = "workspace", "Workspace"
    # Each person (or bot): without `member`, the default for everyone; with it, that one member instead.
    MEMBER = "member", "Member"


class UsageCap(BaseModel):
    """A monthly cap. Each limit is optional; a null one is no limit. Checked when a job or turn starts."""

    workspace = models.ForeignKey("db.Workspace", on_delete=models.CASCADE, related_name="usage_caps")
    scope = models.CharField(max_length=20, choices=CapScope.choices)
    member = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE, null=True, blank=True, related_name="usage_caps"
    )
    # Input plus output tokens.
    max_tokens = models.BigIntegerField(null=True, blank=True)
    # Estimated cost; only usage with a price counts towards it.
    max_cost_usd = models.DecimalField(max_digits=14, decimal_places=2, null=True, blank=True)
    # Coding jobs started; agent turns are not jobs.
    max_coding_jobs = models.PositiveIntegerField(null=True, blank=True)

    class Meta:
        db_table = "usage_caps"
        ordering = ("scope", "created_at")
        constraints = [
            models.UniqueConstraint(
                fields=["workspace", "scope"],
                condition=Q(member__isnull=True, deleted_at__isnull=True),
                name="usage_cap_one_default_per_scope",
            ),
            models.UniqueConstraint(
                fields=["workspace", "member"],
                condition=Q(member__isnull=False, deleted_at__isnull=True),
                name="usage_cap_one_per_member",
            ),
            models.CheckConstraint(
                condition=Q(scope="member") | Q(member__isnull=True), name="usage_cap_member_only_for_member_scope"
            ),
        ]
