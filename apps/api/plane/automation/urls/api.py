# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Public API (personal access tokens), mounted at /api/v1/."""

from plane.automation import views

from ._routes import NAMES, routes

urlpatterns = routes({name: getattr(views, f"Automation{name}APIEndpoint") for name in NAMES}, prefix="api")
