# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.apps import AppConfig


class UsageConfig(AppConfig):
    """What coding jobs and agent turns used (tokens, model, duration), its estimated cost, and monthly caps."""

    name = "plane.usage"
    label = "usage"
    default_auto_field = "django.db.models.BigAutoField"
