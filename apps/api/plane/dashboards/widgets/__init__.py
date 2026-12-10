# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""The widget registry. To add a widget, write its compute function and `Widget` in a module here and append it to
`WIDGETS`; the endpoints, the MCP tool, the layout validation and the web app's widget picker all read this list.
"""

from .base import SIZES, Widget
from .coding import CODING_ACTIVITY
from .customers import CUSTOMER_HEALTH
from .time import TIME_LOGGED
from .work_items import CYCLE_TIME, THROUGHPUT, WORK_AGING

# In the order the widget picker lists them.
WIDGETS: dict[str, Widget] = {
    widget.key: widget for widget in (THROUGHPUT, CYCLE_TIME, WORK_AGING, TIME_LOGGED, CUSTOMER_HEALTH, CODING_ACTIVITY)
}

__all__ = ["SIZES", "WIDGETS", "Widget"]
