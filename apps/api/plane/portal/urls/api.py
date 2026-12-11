# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Staff portal routes on the public API (personal access tokens), mounted at /api/v1/."""

from ._routes import routes

urlpatterns = routes()
