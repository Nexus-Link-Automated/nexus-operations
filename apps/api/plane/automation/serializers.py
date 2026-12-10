# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from rest_framework import serializers

from plane.automation.conditions import CUSTOMER_FIELDS
from plane.automation.events import has_customer_data, without_customer_data
from plane.automation.models import AutomationRule, AutomationRun, RunStatus
from plane.automation.services import MAX_ACTIONS, public_actions


class StrictSerializer(serializers.Serializer):
    """Refuses keys it does not declare, so a misspelled field is an error instead of silently dropped."""

    def to_internal_value(self, data):
        if isinstance(data, dict):
            unknown = sorted(set(data) - set(self.fields))
            if unknown:
                raise serializers.ValidationError({key: ["Unknown field."] for key in unknown})
        return super().to_internal_value(data)


class RuleWriteSerializer(StrictSerializer):
    name = serializers.CharField(max_length=255)
    description = serializers.CharField(max_length=2000, allow_blank=True, required=False)
    enabled = serializers.BooleanField(required=False)
    trigger_type = serializers.CharField(max_length=64)
    trigger_config = serializers.JSONField(required=False)
    conditions = serializers.JSONField(required=False)
    actions = serializers.ListField(child=serializers.JSONField(), max_length=MAX_ACTIONS)
    run_on_automation_events = serializers.BooleanField(required=False)
    max_runs_per_hour = serializers.IntegerField(min_value=1, max_value=1000, required=False)


class DraftTestSerializer(RuleWriteSerializer):
    name = serializers.CharField(max_length=255, required=False)
    work_item_id = serializers.UUIDField(required=False, allow_null=True)


class WorkItemSerializer(StrictSerializer):
    work_item_id = serializers.UUIDField(required=False, allow_null=True)


class RuleSerializer(serializers.ModelSerializer):
    scope = serializers.CharField(read_only=True)
    actions = serializers.SerializerMethodField()
    owner_name = serializers.SerializerMethodField()
    last_run = serializers.SerializerMethodField()

    class Meta:
        model = AutomationRule
        fields = [
            "id",
            "workspace",
            "project",
            "scope",
            "name",
            "description",
            "enabled",
            "trigger_type",
            "trigger_config",
            "conditions",
            "actions",
            "owner",
            "owner_name",
            "run_on_automation_events",
            "max_runs_per_hour",
            "next_run_at",
            "last_run_at",
            "last_run",
            "rate_limited_count",
            "last_rate_limited_at",
            "created_by",
            "created_at",
            "updated_at",
        ]
        read_only_fields = fields

    def get_actions(self, rule):
        return public_actions(rule.actions)

    def get_owner_name(self, rule):
        owner = rule.owner
        return (owner.display_name or owner.first_name) if owner else None

    def get_last_run(self, rule):
        last = self.context.get("last_runs", {}).get(rule.id) if "last_runs" in self.context else None
        if last is None and "last_runs" not in self.context:
            last = rule.runs.order_by("-created_at").first()
        if last is None:
            return None
        return {"id": str(last.id), "status": last.status, "created_at": last.created_at}


def last_runs(rules) -> dict:
    """The newest run of each rule, in one query, for `RuleSerializer(context={"last_runs": ...})`."""
    ids = [rule.id for rule in rules]
    latest = {}
    for run in (
        AutomationRun.objects.filter(rule_id__in=ids)
        .order_by("rule_id", "-created_at")
        .distinct("rule_id")
        .only("id", "rule_id", "status", "created_at")
    ):
        latest[run.rule_id] = run
    return latest


class RunSerializer(serializers.ModelSerializer):
    rule_name = serializers.SerializerMethodField()
    work_item = serializers.UUIDField(source="issue_id", read_only=True)
    event = serializers.SerializerMethodField()
    condition_results = serializers.SerializerMethodField()
    action_results = serializers.SerializerMethodField()
    is_finished = serializers.BooleanField(read_only=True)

    class Meta:
        model = AutomationRun
        fields = [
            "id",
            "rule",
            "rule_name",
            "project",
            "work_item",
            "event_id",
            "trigger_type",
            "event",
            "depth",
            "triggered_by",
            "status",
            "is_finished",
            "conditions_matched",
            "condition_results",
            "action_results",
            "error",
            "attempts",
            "started_at",
            "finished_at",
            "created_at",
        ]
        read_only_fields = fields

    def get_rule_name(self, run):
        return (run.definition or {}).get("name")

    def get_event(self, run):
        if self._shows_customer_data():
            return dict(run.event or {})
        return without_customer_data(run.event)

    def get_condition_results(self, run):
        results = run.condition_results or []
        if self._shows_customer_data():
            return results
        return [
            {**item, "actual": None} if isinstance(item, dict) and item.get("field") in CUSTOMER_FIELDS else item
            for item in results
        ]

    def get_action_results(self, run):
        """A run set off by a customer request may have named something after it (a work item's title, rendered from
        `{{customer_request.name}}`): those names are for workspace admins."""
        results = run.action_results or []
        if self._shows_customer_data() or not has_customer_data(run.event):
            return results
        return [
            {**item, "detail": {key: value for key, value in item["detail"].items() if key != "name"}}
            if isinstance(item, dict) and isinstance(item.get("detail"), dict)
            else item
            for item in results
        ]

    def _shows_customer_data(self) -> bool:
        # Set by the run views for workspace admins; anyone else (and any caller that does not say) sees ids only.
        return bool(self.context.get("show_customer_data"))


class RunDetailSerializer(RunSerializer):
    definition = serializers.SerializerMethodField()

    class Meta(RunSerializer.Meta):
        fields = [*RunSerializer.Meta.fields, "definition"]
        read_only_fields = fields

    def get_definition(self, run):
        definition = dict(run.definition or {})
        definition["actions"] = public_actions(definition.get("actions"))
        return definition


RUN_STATUSES = RunStatus.values
