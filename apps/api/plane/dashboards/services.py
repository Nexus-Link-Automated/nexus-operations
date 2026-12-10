# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Computing a widget (with a short per-viewer cache) and reading, saving and resetting a person's layout."""

from __future__ import annotations

import hashlib
import json
import uuid

from django.conf import settings
from django.core.cache import cache
from django.db import IntegrityError, transaction
from django.utils import timezone

from plane.dashboards.models import DashboardLayout
from plane.dashboards.params import parse_params
from plane.dashboards.scope import ViewerScope
from plane.dashboards.widgets import SIZES, WIDGETS, Widget

CACHE_PREFIX = "dashboards:v1"
MAX_WIDGETS = 24
MAX_ID_LENGTH = 64

# What a person sees before saving a layout, and after resetting it.
DEFAULT_LAYOUT = (
    {"id": "throughput", "widget": "throughput", "size": "M", "params": {}},
    {"id": "cycle-time", "widget": "cycle_time", "size": "M", "params": {}},
    {"id": "work-aging", "widget": "work_aging", "size": "M", "params": {}},
    {"id": "time-logged", "widget": "time_logged", "size": "M", "params": {}},
    {"id": "customer-health", "widget": "customer_health", "size": "L", "params": {}},
    {"id": "coding-activity", "widget": "coding_activity", "size": "L", "params": {}},
)


class DashboardError(Exception):
    def __init__(self, http_status: int, message: str, code: str, errors: dict | None = None):
        super().__init__(message)
        self.http_status = http_status
        self.message = message
        self.code = code
        self.errors = errors

    def body(self) -> dict:
        body = {"error": self.message, "code": self.code}
        if self.errors:
            body["errors"] = self.errors
        return body


def visible_widgets(scope: ViewerScope) -> list[Widget]:
    return [widget for widget in WIDGETS.values() if widget.allowed_for(scope)]


def get_widget(scope: ViewerScope, key: str) -> Widget:
    widget = WIDGETS.get(key)
    if widget is None:
        raise DashboardError(404, "Widget not found.", "WIDGET_NOT_FOUND")
    if not widget.allowed_for(scope):
        raise DashboardError(403, "Only workspace admins can use this widget.", "WIDGET_FORBIDDEN")
    return widget


def _cache_key(scope: ViewerScope, widget: Widget, params: dict) -> str:
    # Keyed by the viewer and by everything they may see (the scope's fingerprint), because results are filtered by
    # permission: a membership change makes a new key at once.
    digest = hashlib.sha256(json.dumps(params, sort_keys=True).encode()).hexdigest()[:24]
    return f"{CACHE_PREFIX}:{scope.workspace_id}:{scope.user_id}:{widget.key}:{scope.fingerprint()}:{digest}"


def compute(scope: ViewerScope, widget: Widget, raw: dict, *, refresh: bool = False) -> dict:
    """The widget's chart-ready data for this viewer. Cached for DASHBOARD_CACHE_SECONDS (60) per viewer, scope and
    parameters; `refresh` recomputes."""
    params, errors = parse_params(widget, raw, scope.tz, strict=False)
    if errors:
        raise DashboardError(400, "The widget parameters are not valid.", "INVALID_PARAMS", errors)
    echo = params.as_dict()
    key = _cache_key(scope, widget, echo)
    ttl = getattr(settings, "DASHBOARD_CACHE_SECONDS", 60)
    if not refresh and ttl:
        cached = cache.get(key)
        if cached is not None:
            return {**cached, "cached": True}
    data = widget.compute(scope.narrowed(params.project_ids), params)
    result = {
        "widget": widget.key,
        "chart": widget.chart,
        "unit": widget.unit,
        "params": echo,
        "timezone": scope.timezone_name,
        "generated_at": timezone.now().isoformat(),
        **data,
    }
    if ttl:
        cache.set(key, result, ttl)
    return {**result, "cached": False}


# --------------------------------------------------------------------------- layout


def _clean_params(widget: Widget, raw, scope: ViewerScope) -> tuple[dict, dict]:
    """(params to store, errors). Stored as given (a relative `range` stays relative), minus empty values."""
    if raw is None:
        raw = {}
    _params, errors = parse_params(widget, raw, scope.tz, strict=True)
    if errors:
        return {}, errors
    cleaned = {}
    for name, value in raw.items():
        if value in (None, "", []):
            continue
        if name == "project_ids":
            value = [str(pk) for pk in _params.project_ids]
        elif name == "limit":
            value = _params.limit
        cleaned[name] = value
    return cleaned, {}


def validate_layout(scope: ViewerScope, items) -> tuple[list, dict]:
    """(widgets to store, errors keyed "widgets[i].field")."""
    if not isinstance(items, list):
        return [], {"widgets": ["Must be a list."]}
    if len(items) > MAX_WIDGETS:
        return [], {"widgets": [f"At most {MAX_WIDGETS} widgets."]}
    errors: dict = {}
    cleaned, seen = [], set()
    for n, item in enumerate(items):
        where = f"widgets[{n}]"
        if not isinstance(item, dict):
            errors[where] = ["Must be an object."]
            continue
        unknown = set(item) - {"id", "widget", "size", "params"}
        if unknown:
            errors[where] = [f"Unknown field(s): {', '.join(sorted(unknown))}."]
            continue
        item_id = item.get("id") or uuid.uuid4().hex
        if not isinstance(item_id, str) or len(item_id) > MAX_ID_LENGTH:
            errors[f"{where}.id"] = [f"Must be text of at most {MAX_ID_LENGTH} characters."]
            continue
        if item_id in seen:
            errors[f"{where}.id"] = ["Each widget in a layout needs its own id."]
            continue
        seen.add(item_id)
        key = item.get("widget")
        widget = WIDGETS.get(key) if isinstance(key, str) else None
        if widget is None or not widget.allowed_for(scope):
            errors[f"{where}.widget"] = [f"Must be one of {', '.join(w.key for w in visible_widgets(scope))}."]
            continue
        size = item.get("size") or widget.default_size
        if size not in SIZES:
            errors[f"{where}.size"] = [f"Must be one of {', '.join(SIZES)}."]
            continue
        params, param_errors = _clean_params(widget, item.get("params"), scope)
        if param_errors:
            for name, messages in param_errors.items():
                errors[f"{where}.params.{name}"] = messages
            continue
        cleaned.append({"id": item_id, "widget": widget.key, "size": size, "params": params})
    return cleaned, errors


def _shown(scope: ViewerScope, widgets: list) -> list:
    """A stored layout as the viewer may see it now: widgets that no longer exist or that they may no longer use drop
    out (a later save then removes them)."""
    return [item for item in widgets if item.get("widget") in WIDGETS and WIDGETS[item["widget"]].allowed_for(scope)]


def get_layout(scope: ViewerScope) -> dict:
    layout = DashboardLayout.objects.filter(workspace_id=scope.workspace_id, user_id=scope.user_id).first()
    if layout is None:
        return {
            "widgets": _shown(scope, [dict(item) for item in DEFAULT_LAYOUT]),
            "is_default": True,
            "updated_at": None,
        }
    return {"widgets": _shown(scope, layout.widgets), "is_default": False, "updated_at": layout.updated_at}


def save_layout(scope: ViewerScope, items) -> dict:
    widgets, errors = validate_layout(scope, items)
    if errors:
        raise DashboardError(400, "The layout is not valid.", "INVALID_LAYOUT", errors)
    for _attempt in range(2):
        try:
            with transaction.atomic():
                updated = DashboardLayout.objects.filter(workspace_id=scope.workspace_id, user_id=scope.user_id).update(
                    widgets=widgets, updated_at=timezone.now(), updated_by_id=scope.user_id
                )
                if not updated:
                    DashboardLayout.objects.create(
                        workspace_id=scope.workspace_id, user_id=scope.user_id, widgets=widgets
                    )
            break
        except IntegrityError:
            # Two first saves raced; the other one created the row, so update it.
            continue
    return get_layout(scope)


def reset_layout(scope: ViewerScope) -> dict:
    DashboardLayout.objects.filter(workspace_id=scope.workspace_id, user_id=scope.user_id).delete(soft=False)
    return get_layout(scope)
