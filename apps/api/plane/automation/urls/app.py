# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""The web app's routes (session cookies), mounted at /api/."""

from plane.automation import views

from ._routes import NAMES, routes

urlpatterns = routes({name: getattr(views, f"Automation{name}AppEndpoint") for name in NAMES}, prefix="app")
