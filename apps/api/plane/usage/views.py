# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Usage endpoints. Each is written once as a mixin and mounted twice, like `plane.coding`: on the public API
(personal access tokens, for MCP and bots) and on the web app's session routes.

Who sees what (members see only their own usage; admins see the workspace):

| Path (under `workspaces/<slug>/`) | Who |
|---|---|
| `usage/me/` | any active member, guests included: their own usage and the caps that apply to them |
| `usage/records/` | admins: every record; others: their own |
| `usage/summary/` | workspace admins |
| `usage/caps/`, `usage/caps/<id>/` | workspace admins (people; not an in-app agent's session) |
| `projects/<id>/work-items/<id>/coding-jobs/<id>/usage/` | the person who started the job, and workspace admins |

The instance's price table is God mode's (`InstanceUsagePriceEndpoint`), and the agent bridge reports turns on the
agents page through `AgentUsageReportEndpoint`.
"""

import re
import uuid
from functools import cached_property

from django.db import IntegrityError, transaction
from django.db.models import Count, Q
from rest_framework import status
from rest_framework.response import Response
from rest_framework.views import APIView

from plane.app.permissions import AgentBridgeSecretPermission
from plane.coding.access import project_access
from plane.coding.exceptions import CodingError, Forbidden, NotFound
from plane.coding.models import CodingJob
from plane.db.models import User, Workspace, WorkspaceMember
from plane.db.models.api import AGENT_SESSION_TOKEN_LABEL, APIToken
from plane.license.api.permissions import InstanceAdminPermission
from plane.license.api.views.base import BaseAPIView as LicenseBaseAPIView
from plane.license.models import AgentDefinition
from plane.usage import services
from plane.usage.models import UsageCap, UsageKind, UsagePrice, UsageRecord, UsageSource
from plane.usage.serializers import (
    UsageCapSerializer,
    UsagePriceSerializer,
    UsageRecordSerializer,
    UsageReportSerializer,
)
from plane.utils.permissions import WorkspaceUserPermission

ADMIN_ROLE = 20
# The longest range a summary covers.
MAX_MONTHS = 36


class _Errors:
    def handle_exception(self, exc):
        if isinstance(exc, CodingError):
            return Response(exc.body(), status=exc.http_status)
        return super().handle_exception(exc)

    @staticmethod
    def invalid(errors) -> Response:
        return Response({"error": "The request is not valid.", "errors": errors}, status=400)


class _WorkspaceUsage(_Errors):
    permission_classes = [WorkspaceUserPermission]

    @cached_property
    def workspace(self) -> Workspace:
        workspace = Workspace.objects.filter(slug=self.kwargs["slug"]).first()
        if workspace is None:
            raise NotFound("Workspace not found.")
        return workspace

    @cached_property
    def role(self) -> int:
        role = (
            WorkspaceMember.objects.filter(workspace=self.workspace, member=self.request.user, is_active=True)
            .values_list("role", flat=True)
            .first()
        )
        if role is None:
            raise Forbidden("You are not a member of this workspace.")
        return role

    @property
    def is_admin(self) -> bool:
        return self.role >= ADMIN_ROLE

    def require_admin(self):
        if not self.is_admin:
            raise Forbidden("Only workspace admins can see the workspace's usage and caps.")

    def refuse_agent_sessions(self):
        """An in-app agent works from text anyone in the workspace can write: it may not change caps."""
        token = getattr(self.request, "auth", None)
        if isinstance(token, str) and APIToken.objects.filter(token=token, label=AGENT_SESSION_TOKEN_LABEL).exists():
            raise Forbidden("An agent session cannot change usage caps.", code="AGENT_SESSION_NOT_ALLOWED")

    @cached_property
    def zone(self):
        return services.workspace_zone(self.workspace)

    def month_range(self, default_months: int = 1):
        """`from` and `to` (`YYYY-MM`, inclusive) as the local start of the first month and of the month after the
        last. Defaults: the last `default_months` months, this one included."""
        errors = {}
        bounds = {}
        for field in ("from", "to"):
            value = self.request.GET.get(field)
            if not value:
                continue
            try:
                bounds[field] = services.parse_month(value, self.zone)
            except ValueError:
                errors[field] = ["Use a month as YYYY-MM."]
        if errors:
            return None, None, errors
        current = services.month_start(self.zone)
        first, last = bounds.get("from"), bounds.get("to")
        if last is None:
            last = max(first, current) if first else current
        if first is None:
            first = services.add_months(last, 1 - default_months)
        if first > last:
            return None, None, {"from": ["Must not be after `to`."]}
        months = (last.year - first.year) * 12 + last.month - first.month + 1
        if months > MAX_MONTHS:
            return None, None, {"from": [f"At most {MAX_MONTHS} months at once."]}
        return first, services.next_month(last), {}

    def filtered(self, records):
        """The record filters every list and summary takes: `kind`, `source`, `agent`, `model`, `project`, `member`
        (members can only filter to themselves)."""
        errors = {}
        params = self.request.GET
        for field, choices in (("kind", UsageKind), ("source", UsageSource)):
            value = params.get(field)
            if value:
                if value not in choices.values:
                    errors[field] = [f"Must be one of {', '.join(choices.values)}."]
                records = records.filter(**{field: value})
        for field in ("agent", "model"):
            if params.get(field):
                records = records.filter(**{field: params[field].strip().lower()})
        for field in ("project", "member"):
            value = params.get(field)
            if not value:
                continue
            parsed = _uuid(value)
            if parsed is None:
                errors[field] = ["Must be an id."]
                continue
            records = records.filter(**{f"{field}_id": parsed})
        return records, errors


def _range_payload(first, end) -> dict:
    return {"from": services.month_label(first), "to": services.month_label(services.add_months(end, -1))}


class UsageSummaryMixin(_WorkspaceUsage):
    def get(self, request, slug):
        """The workspace's usage in a range of months, totalled and grouped by `group_by` (`month`, `member`,
        `agent`, `project`, `model`, `kind`, `source`). Workspace admins."""
        self.require_admin()
        group_by = request.GET.get("group_by") or None
        if group_by and group_by not in services.GROUPS:
            return self.invalid({"group_by": [f"Must be one of {', '.join(services.GROUPS)}."]})
        first, end, errors = self.month_range(default_months=6 if group_by == "month" else 1)
        if errors:
            return self.invalid(errors)
        records, errors = self.filtered(
            UsageRecord.objects.filter(workspace=self.workspace, started_at__gte=first, started_at__lt=end)
        )
        if errors:
            return self.invalid(errors)
        return Response(
            {
                "timezone": str(self.zone),
                **_range_payload(first, end),
                "group_by": group_by,
                **services.summarize(records, group_by, self.zone),
            }
        )


class MyUsageMixin(_WorkspaceUsage):
    def get(self, request, slug):
        """Your own usage (like `summary`, grouped by `group_by`, default `month` over the last 6 months) and every
        cap that applies to you this month, with what is used."""
        self.role  # noqa: B018 - 403 for non-members
        group_by = request.GET.get("group_by", "month") or None
        if group_by and group_by not in services.GROUPS or group_by == "member":
            return self.invalid({"group_by": ["Must be one of month, agent, project, model, kind, source."]})
        first, end, errors = self.month_range(default_months=6 if group_by == "month" else 1)
        if errors:
            return self.invalid(errors)
        records, errors = self.filtered(
            UsageRecord.objects.filter(
                workspace=self.workspace, member=request.user, started_at__gte=first, started_at__lt=end
            )
        )
        if errors:
            return self.invalid(errors)
        return Response(
            {
                "timezone": str(self.zone),
                **_range_payload(first, end),
                "group_by": group_by,
                **services.summarize(records, group_by, self.zone),
                "caps": services.cap_status(self.workspace, request.user),
            }
        )


class UsageRecordListMixin(_WorkspaceUsage):
    def get(self, request, slug):
        """Usage records, newest first: every one for a workspace admin, your own otherwise. Takes `from`/`to`
        (default: this month) and the summary's filters."""
        first, end, errors = self.month_range()
        if errors:
            return self.invalid(errors)
        records = UsageRecord.objects.filter(
            workspace=self.workspace, started_at__gte=first, started_at__lt=end
        ).select_related("member", "coding_job")
        if not self.is_admin:
            records = records.filter(member=request.user)
        records, errors = self.filtered(records)
        if errors:
            return self.invalid(errors)
        return self.paginate(
            request=request,
            queryset=records,
            order_by="-started_at",
            on_results=lambda page: UsageRecordSerializer(page, many=True).data,
            default_per_page=50,
            max_per_page=200,
        )


class UsageCapListMixin(_WorkspaceUsage):
    def get(self, request, slug):
        """The workspace's caps. Workspace admins (members see theirs in `usage/me/`)."""
        self.require_admin()
        caps = UsageCap.objects.filter(workspace=self.workspace).select_related("member")
        return Response(UsageCapSerializer(caps, many=True).data)

    def post(self, request, slug):
        """Set a cap: `{"scope": "workspace" | "member", "member"?: <id>, "max_tokens"?, "max_cost_usd"?,
        "max_coding_jobs"?}`. One per scope and member, so this replaces the one there was. A `member` cap without
        `member` is the default for every member; with it, that member's own instead."""
        self.require_admin()
        self.refuse_agent_sessions()
        serializer = UsageCapSerializer(data=request.data)
        if not serializer.is_valid():
            return self.invalid(serializer.errors)
        data = serializer.validated_data
        member = data.get("member")
        if (
            member is not None
            and not WorkspaceMember.objects.filter(workspace=self.workspace, member=member, is_active=True).exists()
        ):
            return self.invalid({"member": ["Not a member of this workspace."]})
        limits = {field: data.get(field) for field in ("max_tokens", "max_cost_usd", "max_coding_jobs")}
        try:
            with transaction.atomic():
                cap, created = UsageCap.objects.select_for_update().update_or_create(
                    workspace=self.workspace, scope=data["scope"], member=member, defaults=limits
                )
        except IntegrityError:
            # Another admin set the same cap at the same moment: theirs stands; read it back.
            cap, created = UsageCap.objects.get(workspace=self.workspace, scope=data["scope"], member=member), False
        return Response(UsageCapSerializer(cap).data, status=status.HTTP_201_CREATED if created else status.HTTP_200_OK)


class UsageCapDetailMixin(_WorkspaceUsage):
    def get_cap(self) -> UsageCap:
        self.require_admin()
        cap = UsageCap.objects.filter(workspace=self.workspace, pk=self.kwargs["cap_id"]).first()
        if cap is None:
            raise NotFound("Cap not found.")
        return cap

    def get(self, request, slug, cap_id):
        return Response(UsageCapSerializer(self.get_cap()).data)

    def patch(self, request, slug, cap_id):
        """Change a cap's limits (its scope and member stay)."""
        cap = self.get_cap()
        self.refuse_agent_sessions()
        if "scope" in request.data or "member" in request.data:
            return self.invalid({"scope": ["A cap's scope and member cannot change; remove it and set a new one."]})
        serializer = UsageCapSerializer(cap, data=request.data, partial=True)
        if not serializer.is_valid():
            return self.invalid(serializer.errors)
        serializer.save()
        return Response(serializer.data)

    def delete(self, request, slug, cap_id):
        cap = self.get_cap()
        self.refuse_agent_sessions()
        cap.delete(soft=False)
        return Response(status=status.HTTP_204_NO_CONTENT)


class CodingJobUsageMixin(_Errors):
    permission_classes = [WorkspaceUserPermission]

    def get(self, request, slug, project_id, issue_id, job_id):
        """One coding job's usage: the person who started it, and workspace admins. Before a machine reports, the
        record has no tokens (`tokens_reported` false)."""
        access = project_access(request.user, slug, project_id)
        issue = access.visible_issue(issue_id)
        job = CodingJob.objects.filter(pk=job_id, issue=issue).first()
        if job is None:
            raise NotFound("Coding job not found.")
        admin = WorkspaceMember.objects.filter(
            workspace__slug=slug, member=request.user, is_active=True, role__gte=ADMIN_ROLE
        ).exists()
        if job.requested_by_id != request.user.id and not admin:
            raise Forbidden("Only the person who started this job and workspace admins can see its usage.")
        record = UsageRecord.objects.filter(coding_job=job).select_related("member", "coding_job").first()
        if record is None:
            return Response({"job": str(job.id), "tracked": False})
        return Response({"job": str(job.id), "tracked": True, **UsageRecordSerializer(record).data})


# God mode: the price table.


class InstanceUsagePriceEndpoint(_Errors, LicenseBaseAPIView):
    """Instance admins: the price per model (US dollars per million tokens). Empty until set: a model without a price
    has no estimated cost. `models_seen` lists the models agents have reported, with how many records still have no
    cost, so an admin knows which to price."""

    permission_classes = [InstanceAdminPermission]

    def get(self, request, pk=None):
        if pk is not None:
            price = UsagePrice.objects.filter(pk=pk).first()
            if price is None:
                raise NotFound("Price not found.")
            return Response(UsagePriceSerializer(price).data)
        prices = UsagePrice.objects.all()
        priced = set(prices.values_list("model", flat=True))
        seen = (
            UsageRecord.objects.exclude(model="")
            .values("model")
            .annotate(
                records=Count("id"),
                unpriced=Count("id", filter=Q(tokens_reported=True, cost_usd__isnull=True)),
            )
            .order_by("model")
        )
        return Response(
            {
                "results": UsagePriceSerializer(prices, many=True).data,
                "models_seen": [{**row, "has_price": row["model"] in priced} for row in seen],
            }
        )

    def post(self, request):
        serializer = UsagePriceSerializer(data=request.data)
        if not serializer.is_valid():
            return self.invalid(serializer.errors)
        try:
            price = serializer.save()
        except IntegrityError:
            return self.invalid({"model": ["This model already has a price."]})
        _price_later(price.model)
        return Response(UsagePriceSerializer(price).data, status=status.HTTP_201_CREATED)

    def patch(self, request, pk):
        price = UsagePrice.objects.filter(pk=pk).first()
        if price is None:
            raise NotFound("Price not found.")
        serializer = UsagePriceSerializer(price, data=request.data, partial=True)
        if not serializer.is_valid():
            return self.invalid(serializer.errors)
        price = serializer.save()
        _price_later(price.model)
        return Response(UsagePriceSerializer(price).data)

    def delete(self, request, pk):
        price = UsagePrice.objects.filter(pk=pk).first()
        if price is None:
            raise NotFound("Price not found.")
        # Records priced with it keep their cost.
        price.delete(soft=False)
        return Response(status=status.HTTP_204_NO_CONTENT)


def _price_later(model: str) -> None:
    from plane.usage.tasks import price_unpriced_usage

    transaction.on_commit(lambda: price_unpriced_usage.delay(model))


# The agent bridge: turns in chats on the agents page.


_REPORT_ID = re.compile(r"[A-Za-z0-9._:-]{1,64}")


class AgentUsageReportEndpoint(_Errors, APIView):
    """Bridge-only (`AgentBridgeSecretPermission`): one turn of an agents-page chat ended. Body:
    `{"user_id", "workspace_slug", "agent_id", "report_id"?, "usage": {...}}` (`UsageReportSerializer`; `duration_ms`
    is the turn's). Channel mentions and agent DMs report theirs with the reply instead. 204, or 404 for a user,
    workspace or agent that is not (or no longer) there, which the bridge does not retry.

    `report_id` (optional; up to 64 of `A-Z a-z 0-9 . _ : -`) names the turn: the same id again in the workspace is
    the same turn, answered 204 without a second record, so a reporter may retry safely. Without it (older bridges)
    every report is a new turn."""

    authentication_classes: list = []
    permission_classes = [AgentBridgeSecretPermission]
    throttle_classes: list = []

    def post(self, request):
        data = request.data if isinstance(request.data, dict) else {}
        report = UsageReportSerializer(data=data.get("usage") or {})
        if not report.is_valid():
            return self.invalid({"usage": report.errors})
        report_id = data.get("report_id")
        if report_id is not None and not (isinstance(report_id, str) and _REPORT_ID.fullmatch(report_id)):
            return self.invalid({"report_id": ["Up to 64 letters, digits, '.', '_', ':' or '-'."]})
        member = User.objects.filter(pk=_uuid(data.get("user_id")), is_active=True).first()
        workspace = Workspace.objects.filter(slug=str(data.get("workspace_slug") or "")).first()
        agent = AgentDefinition.objects.filter(pk=_uuid(data.get("agent_id"))).first()
        if (
            member is None
            or workspace is None
            or agent is None
            or not WorkspaceMember.objects.filter(workspace=workspace, member=member, is_active=True).exists()
        ):
            raise NotFound("No such member, workspace or agent.")
        if report_id and UsageRecord.objects.filter(workspace=workspace, report_id=report_id).exists():
            # Reported already: the same turn.
            return Response(status=status.HTTP_204_NO_CONTENT)
        try:
            with transaction.atomic():
                services.record_agent_turn(
                    workspace=workspace,
                    member=member,
                    agent=agent,
                    source=UsageSource.AGENTS_PAGE,
                    report=report.validated_data,
                    duration_ms=report.validated_data.get("duration_ms"),
                    report_id=report_id,
                )
        except IntegrityError:
            # The same report, sent twice at once: the other one recorded it.
            if not report_id:
                raise
        return Response(status=status.HTTP_204_NO_CONTENT)


def _uuid(value):
    try:
        return uuid.UUID(str(value))
    except (TypeError, ValueError):
        return None
