# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from rest_framework import serializers

from plane.usage.models import CapScope, UsageCap, UsagePrice, UsageRecord


class StrictSerializer(serializers.Serializer):
    """Refuses keys it does not declare (as `plane.coding`'s does; not imported, which would be circular)."""

    def to_internal_value(self, data):
        if isinstance(data, dict):
            unknown = sorted(set(data) - set(self.fields))
            if unknown:
                raise serializers.ValidationError({key: ["Unknown field."] for key in unknown})
        return super().to_internal_value(data)


# Far above any real job or turn; a bigger number is a broken report.
MAX_TOKENS = 10**12
MAX_DURATION_MS = 7 * 24 * 3600 * 1000


class UsageReportSerializer(StrictSerializer):
    """What a machine (with a job's result) or the agent bridge (with a turn's reply) says was used. Every field is
    optional: the token counts only when the agent's adapter reported them."""

    model = serializers.CharField(max_length=120, required=False, allow_blank=True, trim_whitespace=True)
    input_tokens = serializers.IntegerField(min_value=0, max_value=MAX_TOKENS, required=False)
    output_tokens = serializers.IntegerField(min_value=0, max_value=MAX_TOKENS, required=False)
    cached_read_tokens = serializers.IntegerField(min_value=0, max_value=MAX_TOKENS, required=False)
    cached_write_tokens = serializers.IntegerField(min_value=0, max_value=MAX_TOKENS, required=False)
    duration_ms = serializers.IntegerField(min_value=0, max_value=MAX_DURATION_MS, required=False)
    turns = serializers.IntegerField(min_value=0, max_value=10_000, required=False)


class UsageRecordSerializer(serializers.ModelSerializer):
    member_name = serializers.SerializerMethodField()
    member_is_bot = serializers.SerializerMethodField()
    tokens = serializers.IntegerField(read_only=True)
    cost_usd = serializers.SerializerMethodField()
    coding_job = serializers.UUIDField(source="coding_job_id", read_only=True)
    work_item = serializers.SerializerMethodField()

    class Meta:
        model = UsageRecord
        fields = [
            "id",
            "kind",
            "source",
            "member",
            "member_name",
            "member_is_bot",
            "project",
            "agent",
            "agent_name",
            "agent_id",
            "model",
            "coding_job",
            "work_item",
            "tokens_reported",
            "input_tokens",
            "output_tokens",
            "cached_read_tokens",
            "cached_write_tokens",
            "tokens",
            "duration_ms",
            "turns",
            "cost_usd",
            "started_at",
            "finished_at",
        ]
        read_only_fields = fields

    def get_member_name(self, record) -> str:
        return record.member.display_name if record.member else ""

    def get_member_is_bot(self, record) -> bool:
        return bool(record.member and record.member.is_bot)

    def get_cost_usd(self, record):
        return float(record.cost_usd) if record.cost_usd is not None else None

    def get_work_item(self, record):
        job = record.coding_job
        return str(job.issue_id) if job is not None else None


class UsageCapSerializer(serializers.ModelSerializer):
    member_name = serializers.SerializerMethodField()
    max_cost_usd = serializers.DecimalField(
        max_digits=14, decimal_places=2, min_value=0, required=False, allow_null=True, coerce_to_string=False
    )
    max_tokens = serializers.IntegerField(min_value=0, max_value=10**15, required=False, allow_null=True)
    max_coding_jobs = serializers.IntegerField(min_value=0, max_value=1_000_000, required=False, allow_null=True)

    class Meta:
        model = UsageCap
        fields = [
            "id",
            "scope",
            "member",
            "member_name",
            "max_tokens",
            "max_cost_usd",
            "max_coding_jobs",
            "created_at",
            "updated_at",
        ]
        read_only_fields = ["id", "member_name", "created_at", "updated_at"]
        # The view checks the member and the one-cap-per-scope rule itself, with clear errors.
        validators = []

    def get_member_name(self, cap) -> str:
        return cap.member.display_name if cap.member else ""

    def validate(self, attrs):
        scope = attrs.get("scope", getattr(self.instance, "scope", None))
        member = attrs.get("member", getattr(self.instance, "member", None))
        if scope == CapScope.WORKSPACE and member is not None:
            raise serializers.ValidationError({"member": ["A workspace cap is not for one member."]})
        limits = {
            field: attrs.get(field, getattr(self.instance, field, None))
            for field in ("max_tokens", "max_cost_usd", "max_coding_jobs")
        }
        if all(value is None for value in limits.values()):
            raise serializers.ValidationError(
                {"non_field_errors": ["Set at least one limit: max_tokens, max_cost_usd or max_coding_jobs."]}
            )
        return attrs


class UsagePriceSerializer(serializers.ModelSerializer):
    input_per_million = serializers.DecimalField(
        max_digits=12, decimal_places=6, min_value=0, required=False, allow_null=True, coerce_to_string=False
    )
    cached_input_per_million = serializers.DecimalField(
        max_digits=12, decimal_places=6, min_value=0, required=False, allow_null=True, coerce_to_string=False
    )
    output_per_million = serializers.DecimalField(
        max_digits=12, decimal_places=6, min_value=0, required=False, allow_null=True, coerce_to_string=False
    )

    class Meta:
        model = UsagePrice
        fields = [
            "id",
            "model",
            "input_per_million",
            "cached_input_per_million",
            "output_per_million",
            "created_at",
            "updated_at",
        ]
        read_only_fields = ["id", "created_at", "updated_at"]
        validators = []

    def validate_model(self, value: str) -> str:
        value = value.strip().lower()
        if not value:
            raise serializers.ValidationError("Required.")
        clash = UsagePrice.objects.filter(model=value)
        if self.instance is not None:
            clash = clash.exclude(pk=self.instance.pk)
        if clash.exists():
            raise serializers.ValidationError("This model already has a price.")
        return value
