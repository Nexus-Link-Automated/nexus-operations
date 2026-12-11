# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Customer health (plane.nexus customers): open requests, the oldest one's age, and linked work items."""

from __future__ import annotations

from django.db.models import Count, IntegerField, Min, OuterRef, Q, Subquery, Value
from django.db.models.functions import Coalesce
from django.utils import timezone

from plane.dashboards.params import LIMIT, PROJECTS, Params
from plane.dashboards.scope import ViewerScope
from plane.nexus.models import Customer, CustomerRequest, CustomerWorkItem

from .base import Widget

DONE_GROUPS = ("completed", "cancelled")


def _per_customer(queryset, aggregate, output_field=None):
    """One correlated subquery per measure, so two reverse relations never multiply each other's rows."""
    return Subquery(
        queryset.filter(customer_id=OuterRef("pk"))
        .order_by()
        .values("customer_id")
        .annotate(v=aggregate)
        .values("v")[:1],
        output_field=output_field,
    )


def customer_health(scope: ViewerScope, params: Params) -> dict:
    """The customers with the most open requests (not archived), then the oldest open request.

    Customers and their requests belong to the workspace, and every member sees them on the Customers screens, so
    they are not filtered by project. Linked work items are: only those the viewer may see, in the chosen projects,
    count; a work item linked both directly and through a request counts once.
    """
    now = timezone.now()
    open_requests = CustomerRequest.objects.filter(archived_at__isnull=True)
    links = CustomerWorkItem.objects.filter(issue__deleted_at__isnull=True, issue__is_draft=False).filter(
        scope.issue_q("issue__")
    )
    customers = (
        Customer.objects.filter(workspace_id=scope.workspace_id, archived_at__isnull=True)
        .annotate(
            open_requests=Coalesce(_per_customer(open_requests, Count("id"), IntegerField()), Value(0)),
            oldest_open=_per_customer(open_requests, Min("created_at")),
            items_done=Coalesce(
                _per_customer(
                    links.filter(issue__state__group__in=DONE_GROUPS), Count("issue_id", distinct=True), IntegerField()
                ),
                Value(0),
            ),
            items_open=Coalesce(
                _per_customer(
                    links.exclude(issue__state__group__in=DONE_GROUPS), Count("issue_id", distinct=True), IntegerField()
                ),
                Value(0),
            ),
        )
        .order_by("-open_requests", "oldest_open", "name")
        .values("id", "name", "open_requests", "oldest_open", "items_done", "items_open")
    )
    top = list(customers[: params.limit])
    # A customer without requests still joins one row of NULLs, so "open" also needs a request to be there.
    open_request = Q(requests__id__isnull=False, requests__archived_at__isnull=True, requests__deleted_at__isnull=True)
    totals = Customer.objects.filter(workspace_id=scope.workspace_id, archived_at__isnull=True).aggregate(
        customers=Count("id", distinct=True),
        with_open_requests=Count("id", filter=open_request, distinct=True),
        open_requests=Count("requests", filter=open_request, distinct=True),
    )
    rows = [
        {
            "customer_id": str(row["id"]),
            "name": row["name"],
            "open_requests": row["open_requests"],
            "oldest_open_request_days": (now - row["oldest_open"]).days if row["oldest_open"] else None,
            "items_open": row["items_open"],
            "items_done": row["items_done"],
        }
        for row in top
    ]
    return {
        "categories": [row["name"] for row in rows],
        "series": [
            {"key": "open_requests", "label": "Open requests", "values": [r["open_requests"] for r in rows]},
            {"key": "items_open", "label": "Linked items open", "values": [r["items_open"] for r in rows]},
            {"key": "items_done", "label": "Linked items done", "values": [r["items_done"] for r in rows]},
        ],
        "rows": rows,
        "summary": totals,
    }


CUSTOMER_HEALTH = Widget(
    key="customer_health",
    title="Customer health",
    description="Customers with the most open requests, the oldest open request, and linked work items open vs done.",
    params=(PROJECTS, LIMIT),
    limit=(1, 50, 10),
    compute=customer_health,
    chart="table",
    unit="items",
    default_size="L",
)
