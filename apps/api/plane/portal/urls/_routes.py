# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from collections.abc import Callable

from django.urls import path

from plane.portal.views.admin import (
    CustomerPortalAPIEndpoint,
    PortalContactDetailAPIEndpoint,
    PortalContactInviteAPIEndpoint,
    PortalContactListAPIEndpoint,
    PortalSettingsAPIEndpoint,
    WorkItemCommentPortalAPIEndpoint,
    WorkItemPortalAPIEndpoint,
)

_WS = "workspaces/<str:slug>"
_CUSTOMER = f"{_WS}/customers/<uuid:customer_id>/portal"
_WORK_ITEM = f"{_WS}/projects/<uuid:project_id>/work-items/<uuid:issue_id>/portal"


def routes(wrap: Callable[[type], type] = lambda view: view, prefix: str = "portal") -> list:
    """The staff routes, for either mount; `wrap` turns each public-API view into the one the mount serves."""
    return [
        path(
            f"{_WS}/portal-settings/",
            wrap(PortalSettingsAPIEndpoint).as_view(http_method_names=["get", "patch"]),
            name=f"{prefix}-settings",
        ),
        path(
            f"{_CUSTOMER}/",
            wrap(CustomerPortalAPIEndpoint).as_view(http_method_names=["get", "patch"]),
            name=f"{prefix}-customer",
        ),
        path(
            f"{_CUSTOMER}/contacts/",
            wrap(PortalContactListAPIEndpoint).as_view(http_method_names=["get", "post"]),
            name=f"{prefix}-contacts",
        ),
        path(
            f"{_CUSTOMER}/contacts/<uuid:contact_id>/",
            wrap(PortalContactDetailAPIEndpoint).as_view(http_method_names=["get", "patch", "delete"]),
            name=f"{prefix}-contact",
        ),
        path(
            f"{_CUSTOMER}/contacts/<uuid:contact_id>/invite/",
            wrap(PortalContactInviteAPIEndpoint).as_view(http_method_names=["post"]),
            name=f"{prefix}-contact-invite",
        ),
        path(
            f"{_WORK_ITEM}/",
            wrap(WorkItemPortalAPIEndpoint).as_view(http_method_names=["get"]),
            name=f"{prefix}-work-item",
        ),
        path(
            f"{_WORK_ITEM}/comments/<uuid:comment_id>/",
            wrap(WorkItemCommentPortalAPIEndpoint).as_view(http_method_names=["post", "delete"]),
            name=f"{prefix}-work-item-comment",
        ),
    ]
