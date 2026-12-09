# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""URL routes for the customer feature group.

The same paths are mounted twice: under /api/v1/ for personal access tokens (`urlpatterns`), and under /api/ for the
web app's session (`plane.nexus.urls.app`), as `plane.coding` does.
"""

from collections.abc import Callable

from django.urls import path

from plane.nexus.views.customer import (
    CustomerDetailAPIEndpoint,
    CustomerListCreateAPIEndpoint,
    CustomerPropertyDetailAPIEndpoint,
    CustomerPropertyListCreateAPIEndpoint,
    CustomerPropertyOptionDetailAPIEndpoint,
    CustomerPropertyValueDetailAPIEndpoint,
    CustomerPropertyValueListAPIEndpoint,
    CustomerRequestConvertAPIEndpoint,
    CustomerRequestDetailAPIEndpoint,
    CustomerRequestListCreateAPIEndpoint,
    CustomerWorkItemAPIEndpoint,
    CustomerWorkItemDetailAPIEndpoint,
)

_WS = "workspaces/<str:slug>"
_CUSTOMER = f"{_WS}/customers/<uuid:customer_id>"
_PROPERTY = f"{_WS}/customer-properties/<uuid:property_id>"


def routes(wrap: Callable[[type], type] = lambda view: view, prefix: str = "nexus") -> list:
    """Every customer route; `wrap` turns each public-API view into the one this mount serves."""
    return [
        path(
            f"{_WS}/customer-properties/",
            wrap(CustomerPropertyListCreateAPIEndpoint).as_view(http_method_names=["get", "post"]),
            name=f"{prefix}-customer-properties",
        ),
        path(
            f"{_PROPERTY}/",
            wrap(CustomerPropertyDetailAPIEndpoint).as_view(http_method_names=["get", "patch", "delete"]),
            name=f"{prefix}-customer-property-detail",
        ),
        path(
            f"{_PROPERTY}/options/<uuid:option_id>/",
            wrap(CustomerPropertyOptionDetailAPIEndpoint).as_view(http_method_names=["delete"]),
            name=f"{prefix}-customer-property-option-detail",
        ),
        path(
            f"{_WS}/customers/",
            wrap(CustomerListCreateAPIEndpoint).as_view(http_method_names=["get", "post", "delete"]),
            name=f"{prefix}-customers",
        ),
        path(
            f"{_CUSTOMER}/",
            wrap(CustomerDetailAPIEndpoint).as_view(http_method_names=["get", "patch", "delete"]),
            name=f"{prefix}-customer-detail",
        ),
        path(
            f"{_CUSTOMER}/issues/",
            wrap(CustomerWorkItemAPIEndpoint).as_view(http_method_names=["get", "post"]),
            name=f"{prefix}-customer-work-items",
        ),
        path(
            f"{_CUSTOMER}/issues/<uuid:issue_id>/",
            wrap(CustomerWorkItemDetailAPIEndpoint).as_view(http_method_names=["delete"]),
            name=f"{prefix}-customer-work-item-detail",
        ),
        path(
            f"{_CUSTOMER}/property-values/",
            wrap(CustomerPropertyValueListAPIEndpoint).as_view(http_method_names=["get", "post"]),
            name=f"{prefix}-customer-property-values",
        ),
        path(
            f"{_CUSTOMER}/property-values/<uuid:property_id>/",
            wrap(CustomerPropertyValueDetailAPIEndpoint).as_view(http_method_names=["get", "patch"]),
            name=f"{prefix}-customer-property-value-detail",
        ),
        path(
            f"{_CUSTOMER}/requests/",
            wrap(CustomerRequestListCreateAPIEndpoint).as_view(http_method_names=["get", "post"]),
            name=f"{prefix}-customer-requests",
        ),
        path(
            f"{_CUSTOMER}/requests/<uuid:request_id>/",
            wrap(CustomerRequestDetailAPIEndpoint).as_view(http_method_names=["get", "patch", "delete"]),
            name=f"{prefix}-customer-request-detail",
        ),
        path(
            f"{_CUSTOMER}/requests/<uuid:request_id>/convert/",
            wrap(CustomerRequestConvertAPIEndpoint).as_view(http_method_names=["post"]),
            name=f"{prefix}-customer-request-convert",
        ),
    ]


urlpatterns = routes()
