# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""The contacts' routes, mounted at /api/portal/. Only the portal session is accepted here."""

from django.urls import path

from plane.portal.views.portal import (
    PortalAttachmentDetailEndpoint,
    PortalAttachmentListEndpoint,
    PortalCommentListEndpoint,
    PortalInfoEndpoint,
    PortalLogoutEndpoint,
    PortalMeEndpoint,
    PortalRequestDetailEndpoint,
    PortalRequestLinkEndpoint,
    PortalRequestListEndpoint,
    PortalVerifyEndpoint,
)

_PORTAL = "<str:portal_key>"

urlpatterns = [
    path(f"{_PORTAL}/", PortalInfoEndpoint.as_view(http_method_names=["get"]), name="portal-info"),
    path(f"{_PORTAL}/auth/link/", PortalRequestLinkEndpoint.as_view(http_method_names=["post"]), name="portal-link"),
    path(f"{_PORTAL}/auth/verify/", PortalVerifyEndpoint.as_view(http_method_names=["post"]), name="portal-verify"),
    path(f"{_PORTAL}/auth/logout/", PortalLogoutEndpoint.as_view(http_method_names=["post"]), name="portal-logout"),
    path(f"{_PORTAL}/me/", PortalMeEndpoint.as_view(http_method_names=["get"]), name="portal-me"),
    path(
        f"{_PORTAL}/requests/",
        PortalRequestListEndpoint.as_view(http_method_names=["get", "post"]),
        name="portal-requests",
    ),
    path(
        f"{_PORTAL}/requests/<uuid:request_id>/",
        PortalRequestDetailEndpoint.as_view(http_method_names=["get"]),
        name="portal-request",
    ),
    path(
        f"{_PORTAL}/requests/<uuid:request_id>/comments/",
        PortalCommentListEndpoint.as_view(http_method_names=["get", "post"]),
        name="portal-request-comments",
    ),
    path(
        f"{_PORTAL}/requests/<uuid:request_id>/attachments/",
        PortalAttachmentListEndpoint.as_view(http_method_names=["get", "post"]),
        name="portal-request-attachments",
    ),
    path(
        f"{_PORTAL}/requests/<uuid:request_id>/attachments/<uuid:attachment_id>/",
        PortalAttachmentDetailEndpoint.as_view(http_method_names=["get", "patch"]),
        name="portal-request-attachment",
    ),
]
