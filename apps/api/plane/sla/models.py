# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""SLA policies, the timers they put on customer requests, and the warnings and breaches the timers record.

A policy belongs to a workspace; policies are tried in `sort_order` and the first whose match conditions hold applies.
A timer belongs to one customer request (one row per request, made once the workspace has a policy) and follows the
request's primary work item (the one linked first). Its two clocks, first response and resolution, are computed by
`plane.sla.clock`; see the README for exactly what starts, pauses, stops and breaches them.
"""

from datetime import timedelta

from django.db import models
from django.db.models import Q

from plane.db.models import BaseModel

__all__ = ["Metric", "SLAEvent", "SLAEventKind", "SLAPolicy", "SLATimer", "METRICS"]

DEFAULT_WARNING_PERCENT = 80


class Metric(models.TextChoices):
    FIRST_RESPONSE = "first_response", "First response"
    RESOLUTION = "resolution", "Resolution"


METRICS = (Metric.FIRST_RESPONSE, Metric.RESOLUTION)
# The prefix of a metric's columns on SLATimer.
PREFIX = {Metric.FIRST_RESPONSE: "fr", Metric.RESOLUTION: "res"}


class SLAEventKind(models.TextChoices):
    WARNING = "warning", "Warning"
    BREACHED = "breached", "Breached"


def default_escalation():
    return {"channel_id": None, "notify_assignees": True, "on_warning": True, "on_breach": True}


class SLAPolicy(BaseModel):
    workspace = models.ForeignKey("db.Workspace", on_delete=models.CASCADE, related_name="sla_policies")
    name = models.CharField(max_length=255)
    description = models.TextField(blank=True, default="")
    enabled = models.BooleanField(default=True)
    # Lower first; the first enabled policy that matches a request applies to it.
    sort_order = models.FloatField(default=65535)

    # What it applies to; every condition given must hold (an empty one is not checked):
    # {"customer_ids": [...], "customer_properties": [{"property_id", "values": [...]}],
    #  "priorities": [...], "project_ids": [...]}
    match = models.JSONField(default=dict, blank=True)

    # Targets in minutes of open time; either may be empty (not measured), not both.
    first_response_minutes = models.PositiveIntegerField(null=True, blank=True)
    resolution_minutes = models.PositiveIntegerField(null=True, blank=True)

    # Open time: 24/7, or weekly hours in a time zone minus holidays (`plane.sla.calendar`).
    use_business_hours = models.BooleanField(default=False)
    timezone = models.CharField(max_length=64, default="UTC")
    # [{"weekday": 0-6, "start": "HH:MM", "end": "HH:MM"}]
    business_hours = models.JSONField(default=list, blank=True)
    # ["YYYY-MM-DD"], local dates on which the calendar is closed.
    holidays = models.JSONField(default=list, blank=True)

    # States in which both clocks stop: [{"state_id"}] or [{"name", "group"?}] (name case-insensitive).
    pause_states = models.JSONField(default=list, blank=True)
    # Percent of a target after which a warning is raised.
    warning_percent = models.PositiveSmallIntegerField(default=DEFAULT_WARNING_PERCENT)
    # What happens on a warning or breach without automation rules (`plane.sla.escalation`).
    escalation = models.JSONField(default=default_escalation, blank=True)

    # Bumped whenever something that changes the timers' arithmetic changes; timers record the version they used.
    version = models.PositiveIntegerField(default=1)

    class Meta:
        db_table = "sla_policies"
        ordering = ("sort_order", "created_at")
        indexes = [models.Index(fields=["workspace", "enabled"], name="sla_policy_ws_idx")]

    def __str__(self):
        return self.name

    def target(self, metric) -> timedelta | None:
        minutes = self.first_response_minutes if metric == Metric.FIRST_RESPONSE else self.resolution_minutes
        return timedelta(minutes=minutes) if minutes else None


class SLATimer(BaseModel):
    workspace = models.ForeignKey("db.Workspace", on_delete=models.CASCADE, related_name="sla_timers")
    customer = models.ForeignKey("nexus.Customer", on_delete=models.CASCADE, related_name="sla_timers")
    customer_request = models.ForeignKey("nexus.CustomerRequest", on_delete=models.CASCADE, related_name="sla_timers")
    # The primary work item: the request's earliest linked work item that still exists (None: none linked yet).
    issue = models.ForeignKey("db.Issue", on_delete=models.SET_NULL, null=True, blank=True, related_name="sla_timers")
    project = models.ForeignKey(
        "db.Project", on_delete=models.SET_NULL, null=True, blank=True, related_name="sla_timers"
    )
    # When the primary work item was linked (its state counts from then).
    issue_linked_at = models.DateTimeField(null=True, blank=True)

    policy = models.ForeignKey(SLAPolicy, on_delete=models.SET_NULL, null=True, blank=True, related_name="timers")
    policy_version = models.PositiveIntegerField(default=0)
    # Kept when the policy is deleted, for the report.
    policy_name = models.CharField(max_length=255, blank=True, default="")

    started_at = models.DateTimeField()
    # The clocks' elapsed time is computed up to here; from here on they run unless paused or closed.
    checkpoint_at = models.DateTimeField()
    paused = models.BooleanField(default=False)
    # Resolved: the primary work item is completed or cancelled, or the request is archived.
    closed = models.BooleanField(default=False)
    request_archived = models.BooleanField(default=False)
    reopened_count = models.PositiveIntegerField(default=0)

    # Per clock (fr = first response, res = resolution):
    # target (from the policy), open time elapsed, when it stopped (met or resolved), the projected warning and due
    # instants while it runs, when it crossed them, and whether that crossing was handled (event sent or recorded).
    fr_target = models.DurationField(null=True, blank=True)
    fr_elapsed = models.DurationField(default=timedelta)
    fr_stopped_at = models.DateTimeField(null=True, blank=True)
    fr_warn_at = models.DateTimeField(null=True, blank=True)
    fr_due_at = models.DateTimeField(null=True, blank=True)
    fr_warned_at = models.DateTimeField(null=True, blank=True)
    fr_breached_at = models.DateTimeField(null=True, blank=True)
    fr_warning_sent = models.BooleanField(default=False)
    fr_breach_sent = models.BooleanField(default=False)

    res_target = models.DurationField(null=True, blank=True)
    res_elapsed = models.DurationField(default=timedelta)
    res_stopped_at = models.DateTimeField(null=True, blank=True)
    res_warn_at = models.DateTimeField(null=True, blank=True)
    res_due_at = models.DateTimeField(null=True, blank=True)
    res_warned_at = models.DateTimeField(null=True, blank=True)
    res_breached_at = models.DateTimeField(null=True, blank=True)
    res_warning_sent = models.BooleanField(default=False)
    res_breach_sent = models.BooleanField(default=False)

    # The earliest instant the beat task must look at this timer (a projected crossing, or one not yet handled).
    next_check_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "sla_timers"
        ordering = ("-started_at",)
        constraints = [
            models.UniqueConstraint(
                fields=["customer_request"], condition=Q(deleted_at__isnull=True), name="sla_timer_one_per_request"
            )
        ]
        indexes = [
            models.Index(fields=["next_check_at"], name="sla_timer_due_idx", condition=Q(next_check_at__isnull=False)),
            models.Index(fields=["workspace", "closed"], name="sla_timer_ws_idx"),
            models.Index(fields=["issue"], name="sla_timer_issue_idx"),
        ]

    def __str__(self):
        return f"SLA timer {self.pk}"

    @property
    def running(self) -> bool:
        return not self.paused and not self.closed

    def get(self, metric, name):
        return getattr(self, f"{PREFIX[metric]}_{name}")

    def put(self, metric, name, value):
        setattr(self, f"{PREFIX[metric]}_{name}", value)


class SLAEvent(BaseModel):
    """A warning or breach a timer crossed. `silent` ones were recorded without sending anything (crossed already
    when a policy was applied or changed). Unique per crossing instant, so a crossing is handled once."""

    workspace = models.ForeignKey("db.Workspace", on_delete=models.CASCADE, related_name="sla_events")
    timer = models.ForeignKey(SLATimer, on_delete=models.CASCADE, related_name="events")
    policy = models.ForeignKey(SLAPolicy, on_delete=models.SET_NULL, null=True, blank=True, related_name="+")
    metric = models.CharField(max_length=32, choices=Metric.choices)
    kind = models.CharField(max_length=16, choices=SLAEventKind.choices)
    crossed_at = models.DateTimeField()
    silent = models.BooleanField(default=False)
    # The default escalation (channel post, assignee notifications) once done, with what it did.
    escalated_at = models.DateTimeField(null=True, blank=True)
    escalation_result = models.JSONField(default=dict, blank=True)

    class Meta:
        db_table = "sla_events"
        ordering = ("-crossed_at",)
        constraints = [
            models.UniqueConstraint(
                fields=["timer", "metric", "kind", "crossed_at"], name="sla_event_once_per_crossing"
            )
        ]
