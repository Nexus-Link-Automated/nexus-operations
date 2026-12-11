# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.apps import AppConfig


class PortalConfig(AppConfig):
    """The customer portal: a customer's contacts sign in with an emailed link and follow their own requests."""

    name = "plane.portal"
    label = "portal"
    default_auto_field = "django.db.models.BigAutoField"
