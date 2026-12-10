# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from celery import shared_task

from plane.usage.services import price_unpriced


@shared_task
def price_unpriced_usage(model: str) -> int:
    """After an instance admin sets a model's price: cost the records of that model that have tokens and no cost
    yet. Records already priced keep the cost they had."""
    return price_unpriced(model)
