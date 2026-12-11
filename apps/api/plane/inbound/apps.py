# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.apps import AppConfig


class InboundConfig(AppConfig):
    """Email and web forms into a project's Intake, with optional AI triage suggestions."""

    name = "plane.inbound"
    label = "inbound"
    default_auto_field = "django.db.models.BigAutoField"
