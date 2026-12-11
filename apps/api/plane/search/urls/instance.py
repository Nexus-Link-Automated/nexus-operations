# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""God mode → Search, mounted at /api/instances/search/ (instance admins)."""

from django.urls import path

from plane.search import views

urlpatterns = [
    path("settings/", views.InstanceSearchSettingsEndpoint.as_view(), name="instance-search-settings"),
    path("backfill/", views.InstanceSearchBackfillEndpoint.as_view(), name="instance-search-backfill"),
    path("vectors/", views.InstanceSearchVectorsEndpoint.as_view(), name="instance-search-vectors"),
]
