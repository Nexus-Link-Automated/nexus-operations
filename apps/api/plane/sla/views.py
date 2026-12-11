# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""SLA endpoints, each written once as a mixin and mounted twice: `...APIEndpoint` for the public API (personal
access tokens, for MCP and agents) and `...AppEndpoint` for the web app (session cookies)."""

from __future__ import annotations

import csv
import io
import uuid
from datetime import datetime, time, timedelta
from datetime import timezone as dt_timezone
from functools import cached_property

from django.db.models import Count, Q
from django.db.models.functions import TruncMonth
from django.http import StreamingHttpResponse
from django.utils import timezone
from rest_framework import status
from rest_framework.response import Response

from plane.api.views.base import BaseAPIView as PublicBaseAPIView
from plane.app.views.base import BaseAPIView as AppBaseAPIView
from plane.sla import clock
from plane.sla.access import SLAAccess, sla_access
from plane.sla.exceptions import Invalid, NotFound, SLAError
from plane.sla.models import METRICS, SLAEvent, SLAPolicy, SLATimer
from plane.sla.policies import calendar_for
from plane.sla.serializers import (
    PolicySerializer,
    PolicyWriteSerializer,
    delete_policy,
    reorder_policies,
    save_policy,
    timer_data,
)
from plane.utils.permissions import WorkspaceUserPermission

TIMER_STATUSES = ("open", "closed", "running", "warning", "paused", "breached", "met")
EXPORT_LIMIT = 50_000
REPORT_MAX_DAYS = 3 * 366


def _uuid(value, name):
    try:
        return str(uuid.UUID(str(value)))
    except (TypeError, ValueError, AttributeError):
        raise Invalid(f"{name} must be an id.", errors={name: "Must be an id."})


def _breached_q(prefix: str, now) -> Q:
    return Q(**{f"{prefix}_breached_at__isnull": False}) | Q(
        paused=False, closed=False, **{f"{prefix}_due_at__lt": now}
    )


def _warning_q(prefix: str, now) -> Q:
    return Q(**{f"{prefix}_warned_at__isnull": False}) | Q(paused=False, closed=False, **{f"{prefix}_warn_at__lt": now})


def status_q(name: str, now) -> Q:
    """The timers whose overall status (`clock.overall_status`) is `name`, as a query."""
    breached = _breached_q("fr", now) | _breached_q("res", now)
    warning = (_warning_q("fr", now) & Q(fr_stopped_at__isnull=True)) | (
        _warning_q("res", now) & Q(res_stopped_at__isnull=True)
    )
    if name == "open":
        return Q(closed=False)
    if name == "closed":
        return Q(closed=True)
    if name == "breached":
        return breached
    if name == "met":
        return Q(closed=True) & ~breached
    if name == "warning":
        return Q(closed=False, paused=False) & ~breached & warning
    if name == "paused":
        return Q(closed=False, paused=True) & ~breached
    return Q(closed=False, paused=False) & ~breached & ~warning  # running


class SLAEndpointMixin:
    # Active members of the workspace in the URL; everything finer is `plane.sla.access`.
    permission_classes = [WorkspaceUserPermission]

    @cached_property
    def access(self) -> SLAAccess:
        return sla_access(self.request.user, self.kwargs["slug"])

    def handle_exception(self, exc):
        if isinstance(exc, SLAError):
            return Response(exc.body(), status=exc.http_status)
        return super().handle_exception(exc)

    def get_policy(self, policy_id) -> SLAPolicy:
        policy = SLAPolicy.objects.filter(workspace=self.access.workspace, pk=policy_id).first()
        if policy is None:
            raise NotFound("SLA policy not found.")
        return policy

    @staticmethod
    def write_data(request, partial: bool) -> dict:
        if not isinstance(request.data, dict):
            raise Invalid("Send a JSON object.")
        serializer = PolicyWriteSerializer(data=request.data, partial=partial)
        if not serializer.is_valid():
            raise Invalid(
                "The SLA policy is not valid.",
                errors={key: " ".join(str(item) for item in value) for key, value in serializer.errors.items()},
            )
        unknown = set(request.data) - set(PolicyWriteSerializer().fields)
        if unknown:
            raise Invalid("Unknown fields.", errors={key: "Unknown field." for key in sorted(unknown)})
        return dict(serializer.validated_data)

    def timers(self):
        return SLATimer.objects.filter(workspace=self.access.workspace).select_related(
            "policy", "customer", "customer_request", "issue", "issue__project"
        )

    def date_range(self, request):
        """`from` and `to` (YYYY-MM-DD, `to` included) on when timers started; default the last 180 days."""
        today = timezone.now().date()
        try:
            start = datetime.strptime(request.GET["from"], "%Y-%m-%d").date() if request.GET.get("from") else None
            end = datetime.strptime(request.GET["to"], "%Y-%m-%d").date() if request.GET.get("to") else today
        except ValueError:
            raise Invalid("Give dates as YYYY-MM-DD.", errors={"from": "Give dates as YYYY-MM-DD."})
        start = start or end - timedelta(days=180)
        if start > end or (end - start).days > REPORT_MAX_DAYS:
            raise Invalid(
                f"`from` must be before `to`, at most {REPORT_MAX_DAYS} days apart.",
                errors={"from": "Out of range."},
            )
        return (
            datetime.combine(start, time.min, tzinfo=dt_timezone.utc),
            datetime.combine(end + timedelta(days=1), time.min, tzinfo=dt_timezone.utc),
        )

    def filtered_timers(self, request):
        queryset = self.timers().exclude(policy_name="")
        now = timezone.now()
        state = request.GET.get("status")
        if state:
            if state not in TIMER_STATUSES:
                raise Invalid(
                    f"status must be one of {', '.join(TIMER_STATUSES)}.",
                    errors={"status": "Unknown status."},
                )
            queryset = queryset.filter(status_q(state, now))
        for param, field in (
            ("policy_id", "policy_id"),
            ("customer_id", "customer_id"),
            ("customer_request_id", "customer_request_id"),
            ("work_item_id", "issue_id"),
            ("project_id", "project_id"),
        ):
            if request.GET.get(param):
                queryset = queryset.filter(**{field: _uuid(request.GET[param], param)})
        return queryset


# --------------------------------------------------------------------------- policies


class SLAPolicyListMixin(SLAEndpointMixin):
    def get(self, request, slug):
        """The workspace's policies in the order they are tried. Members and admins."""
        policies = SLAPolicy.objects.filter(workspace=self.access.workspace).order_by("sort_order", "created_at")
        return Response(PolicySerializer(policies, many=True).data)

    def post(self, request, slug):
        """Create a policy (tried after the existing ones). Workspace admins."""
        self.access.require_admin("Only workspace admins can manage SLA policies.")
        data = self.write_data(request, partial=False)
        policy = save_policy(self.access.workspace, request.user, data)
        return Response(PolicySerializer(policy).data, status=status.HTTP_201_CREATED)


class SLAPolicyDetailMixin(SLAEndpointMixin):
    def get(self, request, slug, policy_id):
        return Response(PolicySerializer(self.get_policy(policy_id)).data)

    def patch(self, request, slug, policy_id):
        """Change a policy; only what is sent changes. Open timers are replayed when it changes their arithmetic."""
        policy = self.get_policy(policy_id)
        self.access.require_admin("Only workspace admins can manage SLA policies.")
        data = self.write_data(request, partial=True)
        policy = save_policy(self.access.workspace, request.user, data, policy)
        return Response(PolicySerializer(policy).data)

    def delete(self, request, slug, policy_id):
        """Delete a policy. Open timers move to the next matching policy; resolved ones keep their result."""
        policy = self.get_policy(policy_id)
        self.access.require_admin("Only workspace admins can manage SLA policies.")
        delete_policy(policy)
        return Response(status=status.HTTP_204_NO_CONTENT)


class SLAPolicyReorderMixin(SLAEndpointMixin):
    def post(self, request, slug):
        """`{"policy_ids": [...]}`: every policy of the workspace, in the order to try them. Workspace admins."""
        self.access.require_admin("Only workspace admins can manage SLA policies.")
        policy_ids = request.data.get("policy_ids") if isinstance(request.data, dict) else None
        if not isinstance(policy_ids, list):
            raise Invalid("Give policy_ids, a list of ids.", errors={"policy_ids": "Give a list of ids."})
        policies = reorder_policies(self.access.workspace, [_uuid(pk, "policy_ids") for pk in policy_ids])
        return Response(PolicySerializer(policies, many=True).data)


# --------------------------------------------------------------------------- timers


class SLATimerListMixin(SLAEndpointMixin):
    def get(self, request, slug):
        """Timers of the workspace's customer requests (those a policy applies or applied to), newest first. Filter
        with `status` (open, closed, running, warning, paused, breached, met), `policy_id`, `customer_id`,
        `customer_request_id`, `work_item_id`, `project_id`. Workspace admins."""
        self.access.require_admin("Only workspace admins can list the workspace's SLA timers.")
        queryset = self.filtered_timers(request)
        now = timezone.now()

        def results(timers):
            return [timer_data(timer, show_customer=True, now=now) for timer in timers]

        return self.paginate(
            request=request,
            queryset=queryset,
            order_by="-started_at",
            on_results=results,
            default_per_page=50,
            max_per_page=100,
        )


class SLATimerDetailMixin(SLAEndpointMixin):
    def get(self, request, slug, timer_id):
        """One timer with its warnings and breaches (and what their escalation did). Workspace admins."""
        self.access.require_admin("Only workspace admins can read the workspace's SLA timers.")
        timer = self.timers().filter(pk=timer_id).first()
        if timer is None:
            raise NotFound("SLA timer not found.")
        events = SLAEvent.objects.filter(timer=timer).order_by("crossed_at", "created_at")
        return Response(timer_data(timer, show_customer=True, events=list(events)))


class SLAWorkItemTimersMixin(SLAEndpointMixin):
    def get(self, request, slug, project_id, issue_id):
        """The SLA timers of the customer requests this work item is linked to (as primary work item or not),
        most urgent first. Members who can see the work item; customer names for workspace admins only."""
        from plane.nexus.models import CustomerWorkItem

        project = self.access.project(project_id)
        issue = self.access.visible_issue(project, issue_id)
        request_ids = CustomerWorkItem.objects.filter(issue=issue, customer_request__isnull=False).values(
            "customer_request_id"
        )
        timers = list(self.timers().filter(customer_request_id__in=request_ids).exclude(policy_name=""))
        now = timezone.now()
        visible = self.access.visible_project_ids()
        data = [
            timer_data(timer, show_customer=self.access.is_admin, visible_projects=visible, now=now) for timer in timers
        ]
        data.sort(key=lambda item: _urgency(item))
        return Response(data)


class SLAProjectBadgesMixin(SLAEndpointMixin):
    def get(self, request, slug, project_id):
        """`?work_item_ids=a,b,c` (up to 200): the most urgent SLA status of each, for list views. Work items with
        no timer are left out. Members of the project."""
        from plane.nexus.models import CustomerWorkItem

        project = self.access.project(project_id)
        raw = [pk for pk in (request.GET.get("work_item_ids") or "").split(",") if pk.strip()]
        if len(raw) > 200:
            raise Invalid("At most 200 work items.", errors={"work_item_ids": "At most 200."})
        ids = [_uuid(pk.strip(), "work_item_ids") for pk in raw]
        links = CustomerWorkItem.objects.filter(
            issue_id__in=ids,
            issue__project=project,
            customer_request__isnull=False,
        ).values_list("issue_id", "customer_request_id")
        by_request: dict = {}
        for issue_id, request_id in links:
            by_request.setdefault(str(request_id), set()).add(str(issue_id))
        now = timezone.now()
        badges: dict = {}
        if by_request:
            for timer in self.timers().filter(customer_request_id__in=list(by_request)).exclude(policy_name=""):
                compact = _badge(timer, now)
                for issue_id in by_request.get(str(timer.customer_request_id), ()):
                    if issue_id not in badges or _urgency(compact) < _urgency(badges[issue_id]):
                        badges[issue_id] = compact
        return Response(badges)


_ORDER = {"breached": 0, "warning": 1, "running": 2, "paused": 3, "met": 4, "none": 5}


def _urgency(item: dict):
    due = [
        item[metric]["due_at"]
        for metric in ("first_response", "resolution")
        if item.get(metric) and item[metric].get("due_at") and item[metric]["status"] in ("running", "warning")
    ]
    return (_ORDER.get(item["status"], 9), min(due) if due else "9999")


def _badge(timer, now) -> dict:
    """The clock that matters most of a timer: the open one due first, else the worse result."""
    calendar = calendar_for(timer.policy) if timer.policy is not None else None
    from plane.sla.calendar import ALWAYS
    from plane.sla.serializers import clock_data

    calendar = calendar or ALWAYS
    clocks = {metric.value: clock_data(timer, metric, now, calendar) for metric in METRICS}
    open_clocks = [
        (metric, data)
        for metric, data in clocks.items()
        if data["status"] in ("running", "warning", "paused", "breached") and data["stopped_at"] is None
    ]
    if open_clocks:
        metric, data = min(open_clocks, key=lambda pair: (_ORDER[pair[1]["status"]], pair[1]["due_at"] or "9999"))
    else:
        measured = [(metric, data) for metric, data in clocks.items() if data["status"] != "none"]
        metric, data = (
            min(measured, key=lambda pair: _ORDER[pair[1]["status"]])
            if measured
            else ("resolution", clocks["resolution"])
        )
    return {
        "timer_id": str(timer.id),
        "status": clock.overall_status(timer, now),
        "metric": metric,
        "first_response": clocks["first_response"],
        "resolution": clocks["resolution"],
        **{key: data[key] for key in ("due_at", "remaining_seconds")},
        "clock_status": data["status"],
        "policy_name": timer.policy_name,
    }


# --------------------------------------------------------------------------- report


class SLAReportMixin(SLAEndpointMixin):
    def get(self, request, slug):
        """Open timers by status now, and for timers started between `from` and `to`: met, breached and the breach
        rate by policy, by customer and by month. Workspace admins."""
        self.access.require_admin("Only workspace admins can see the SLA report.")
        start, end = self.date_range(request)
        now = timezone.now()
        base = SLATimer.objects.filter(workspace=self.access.workspace).exclude(policy_name="")
        open_counts = {
            name: base.filter(Q(closed=False) & status_q(name, now)).count()
            for name in ("running", "warning", "paused", "breached")
        }
        period = base.filter(started_at__gte=start, started_at__lt=end)
        if request.GET.get("policy_id"):
            period = period.filter(policy_id=_uuid(request.GET["policy_id"], "policy_id"))
        if request.GET.get("customer_id"):
            period = period.filter(customer_id=_uuid(request.GET["customer_id"], "customer_id"))
        breached = status_q("breached", now)
        aggregates = {
            "total": Count("id"),
            "open": Count("id", filter=Q(closed=False)),
            "met": Count("id", filter=Q(closed=True) & ~breached),
            "breached": Count("id", filter=breached),
            "first_response_breached": Count("id", filter=_breached_q("fr", now)),
            "resolution_breached": Count("id", filter=_breached_q("res", now)),
        }

        def rows(queryset, *keys):
            result = []
            for row in queryset.values(*keys).annotate(**aggregates).order_by(*keys):
                decided = row["met"] + row["breached"]
                row["breach_rate"] = round(row["breached"] / decided, 4) if decided else None
                result.append(row)
            return result

        by_policy = rows(period, "policy_id", "policy_name")
        by_customer = rows(period, "customer_id", "customer__name")
        by_month = rows(period.annotate(month=TruncMonth("started_at", tzinfo=dt_timezone.utc)), "month")
        for row in by_customer:
            row["customer_name"] = row.pop("customer__name")
        for row in by_month:
            row["month"] = row["month"].strftime("%Y-%m")
        totals = period.aggregate(**aggregates)
        decided = totals["met"] + totals["breached"]
        totals["breach_rate"] = round(totals["breached"] / decided, 4) if decided else None
        return Response(
            {
                "from": start.date().isoformat(),
                "to": (end - timedelta(days=1)).date().isoformat(),
                "open_by_status": open_counts,
                "totals": totals,
                "by_policy": [
                    {**row, "policy_id": str(row["policy_id"]) if row["policy_id"] else None} for row in by_policy
                ],
                "by_customer": [{**row, "customer_id": str(row["customer_id"])} for row in by_customer],
                "by_month": by_month,
            }
        )


CSV_COLUMNS = (
    "timer_id",
    "customer",
    "customer_request",
    "work_item",
    "policy",
    "status",
    "started_at",
    "closed",
    "reopened_count",
    "first_response_status",
    "first_response_target_minutes",
    "first_response_elapsed_minutes",
    "first_response_due_at",
    "first_response_stopped_at",
    "first_response_breached_at",
    "resolution_status",
    "resolution_target_minutes",
    "resolution_elapsed_minutes",
    "resolution_due_at",
    "resolution_stopped_at",
    "resolution_breached_at",
)


def _cell(value) -> str:
    """A CSV cell a spreadsheet will not run as a formula."""
    text = "" if value is None else str(value)
    return "'" + text if text[:1] in ("=", "+", "-", "@", "\t", "\r") else text


class SLAReportExportMixin(SLAEndpointMixin):
    def get(self, request, slug):
        """The timers started between `from` and `to` (same filters as the timer list), as CSV. Workspace admins."""
        self.access.require_admin("Only workspace admins can export the SLA report.")
        start, end = self.date_range(request)
        queryset = (
            self.filtered_timers(request)
            .filter(started_at__gte=start, started_at__lt=end)
            .order_by("started_at")[:EXPORT_LIMIT]
        )
        now = timezone.now()

        def line(values):
            buffer = io.StringIO()
            csv.writer(buffer).writerow([_cell(value) for value in values])
            return buffer.getvalue()

        def stream():
            yield line(CSV_COLUMNS)
            for timer in queryset.iterator(chunk_size=500):
                data = timer_data(timer, show_customer=True, now=now)
                work_item = data["work_item"]
                row = [
                    data["id"],
                    data["customer"]["name"],
                    data["customer_request"]["name"],
                    f"{work_item['key']} {work_item['name']}" if work_item else "",
                    timer.policy_name,
                    data["status"],
                    data["started_at"],
                    "yes" if timer.closed else "no",
                    timer.reopened_count,
                ]
                for metric in ("first_response", "resolution"):
                    item = data[metric]
                    row += [
                        item["status"],
                        item["target_minutes"],
                        item["elapsed_seconds"] // 60 if item["elapsed_seconds"] is not None else "",
                        item["due_at"],
                        item["stopped_at"],
                        item["breached_at"],
                    ]
                yield line(row)

        response = StreamingHttpResponse(stream(), content_type="text/csv; charset=utf-8")
        last = (end - timedelta(days=1)).date().isoformat()
        response["Content-Disposition"] = f'attachment; filename="sla-report-{start.date().isoformat()}-{last}.csv"'
        return response


# --------------------------------------------------------------------------- the two mounts

_MIXINS = {
    "PolicyList": SLAPolicyListMixin,
    "PolicyDetail": SLAPolicyDetailMixin,
    "PolicyReorder": SLAPolicyReorderMixin,
    "TimerList": SLATimerListMixin,
    "TimerDetail": SLATimerDetailMixin,
    "WorkItemTimers": SLAWorkItemTimersMixin,
    "ProjectBadges": SLAProjectBadgesMixin,
    "Report": SLAReportMixin,
    "ReportExport": SLAReportExportMixin,
}

API_VIEWS = {name: type(f"SLA{name}APIEndpoint", (mixin, PublicBaseAPIView), {}) for name, mixin in _MIXINS.items()}
APP_VIEWS = {name: type(f"SLA{name}AppEndpoint", (mixin, AppBaseAPIView), {}) for name, mixin in _MIXINS.items()}
