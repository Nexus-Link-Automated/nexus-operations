# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Public web forms, mounted at /api/public/ next to the space app's endpoints. No authentication."""

from django.urls import path

from plane.inbound import views

urlpatterns = [
    path("inbound-forms/<str:anchor>/", views.PublicFormEndpoint.as_view(), name="public-inbound-form"),
    path(
        "inbound-forms/<str:anchor>/submit/",
        views.PublicFormSubmitEndpoint.as_view(),
        name="public-inbound-form-submit",
    ),
]
