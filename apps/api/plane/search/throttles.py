# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Per-user rate limits on searching and asking (`settings.SEARCH_RATE_LIMITS`), on top of the API's own.

Each limit is one or more DRF rates and all of them apply. Counted by user in the shared cache, like Nexus
Messages' limits (`plane.chat.throttles`).
"""

from django.conf import settings
from rest_framework.throttling import SimpleRateThrottle


class SearchRateThrottle(SimpleRateThrottle):
    def __init__(self, name, rate):
        self.name = name
        self.rate = rate
        super().__init__()

    def get_cache_key(self, request, view):
        if not request.user or not request.user.is_authenticated:
            return None
        return f"search_throttle:{self.name}:{self.duration}:{request.user.pk}"


def search_throttles(name):
    return [SearchRateThrottle(name, rate) for rate in settings.SEARCH_RATE_LIMITS[name].split(",")]
