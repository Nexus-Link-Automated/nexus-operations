# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""The portal session opens the portal endpoints and nothing else, and they open to nothing but it.

The routes come from Django's own resolver, so a route added later is covered without editing this file.
"""

import re
import uuid

import pytest
from django.conf import settings
from django.core.cache import cache
from django.urls import URLPattern, URLResolver, get_resolver
from rest_framework.test import APIClient

from plane.portal.auth import PortalSessionAuthentication

_CONVERTER = re.compile(r"<(?:(?P<kind>\w+):)?(?P<name>\w+)>")


def _routes():
    """(route text, view class) for every DRF view Django routes."""
    found = []

    def walk(patterns, prefix):
        for pattern in patterns:
            text = prefix + str(pattern.pattern)
            if isinstance(pattern, URLResolver):
                walk(pattern.url_patterns, text)
            elif isinstance(pattern, URLPattern):
                view = getattr(pattern.callback, "cls", None) or getattr(pattern.callback, "view_class", None)
                if view is not None:
                    found.append((text, view, pattern.callback))

    walk(get_resolver().url_patterns, "")
    return found


def _is_portal(route):
    return route.startswith("api/portal/")


def _auth_classes(view):
    classes = getattr(view, "authentication_classes", None)
    return list(classes) if classes is not None else list(settings.REST_FRAMEWORK["DEFAULT_AUTHENTICATION_CLASSES"])


@pytest.mark.contract
def test_only_portal_routes_use_the_portal_session():
    routes = _routes()
    portal = [r for r in routes if _is_portal(r[0])]
    assert len(portal) == 10
    assert PortalSessionAuthentication not in [
        cls for cls in settings.REST_FRAMEWORK["DEFAULT_AUTHENTICATION_CLASSES"] if isinstance(cls, type)
    ]
    for route, view, _ in routes:
        classes = _auth_classes(view)
        if _is_portal(route):
            # Nothing but the portal session (or nothing at all, before sign-in).
            assert classes in ([PortalSessionAuthentication], []), route
        else:
            assert PortalSessionAuthentication not in classes, route


def _fill(route, slug):
    """A concrete path for a route: the real workspace slug, made-up ids for the rest."""
    if "(?" in route or "^" in route or "$" in route:
        return None

    def value(match):
        kind, name = match.group("kind") or "str", match.group("name")
        if kind == "uuid":
            return str(uuid.uuid4())
        if kind == "int":
            return "1"
        if name == "slug":
            return slug
        return "x"

    return "/" + _CONVERTER.sub(value, route)


@pytest.mark.contract
def test_the_portal_cookie_opens_no_plane_endpoint(world, portal_client):
    """Every GET route outside the portal answers a request carrying a live portal session exactly as it answers an
    anonymous one."""
    contact = portal_client(world["ada"])
    cookie = contact.cookie.value
    slug = world["acme"].workspace.slug
    differences, checked = [], 0
    for route, _, callback in _routes():
        if _is_portal(route):
            continue
        path = _fill(route, slug)
        if path is None:
            continue
        verbs = getattr(callback, "actions", None)
        if verbs is not None and "get" not in verbs:
            continue
        cache.delete_pattern("throttle_*")
        cache.delete_pattern("api_key:*")
        anonymous = APIClient(raise_request_exception=False).get(path, HTTP_ORIGIN="http://testserver").status_code
        cache.delete_pattern("throttle_*")
        with_cookie = APIClient(raise_request_exception=False)
        with_cookie.cookies["portal-session"] = cookie
        answer = with_cookie.get(path, HTTP_ORIGIN="http://testserver", HTTP_X_PORTAL_CSRF=contact.csrf).status_code
        checked += 1
        if answer != anonymous:
            differences.append((path, anonymous, answer))
    assert checked > 300
    assert differences == []
