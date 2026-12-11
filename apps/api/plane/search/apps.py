# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.apps import AppConfig


class SearchConfig(AppConfig):
    """One search over work items, pages and messages, with optional embeddings, and answers with citations."""

    name = "plane.search"
    label = "search"
    default_auto_field = "django.db.models.BigAutoField"

    def ready(self):
        from plane.search import signals  # noqa: F401  (connects the receivers)
