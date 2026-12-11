# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Portal sign-in: emailed single-use links, portal sessions, and the authentication the portal endpoints use.

The portal session is separate from Plane's in every way:

- Its own cookie (`PORTAL_COOKIE`), scoped to the portal API path, HttpOnly, SameSite=Lax, and Secure whenever Plane's
  own cookies are (or the request is https). Plane's session middleware never reads it, and no Plane endpoint lists
  `PortalSessionAuthentication`, so it opens nothing outside /api/portal/.
- `PortalSessionAuthentication` is the only authenticator on the portal endpoints, so a Plane session cookie, a
  personal access token or a bot token gets 401 there.
- Every request re-checks that the contact is still active, its customer still exists with the portal on, and the
  workspace portal is on. Turning any of them off ends the sessions at once (`end_sessions` also deletes the rows).

Writes need the session's CSRF token in `X-Portal-CSRF` (handed out by `GET me/`), on top of the origin check
Plane's own session uses.
"""

import hashlib
import hmac
import secrets
from dataclasses import dataclass
from datetime import timedelta

from django.conf import settings
from django.core.cache import cache
from django.db.models import Q
from django.utils import timezone
from rest_framework.authentication import BaseAuthentication
from rest_framework.exceptions import AuthenticationFailed, PermissionDenied
from rest_framework.throttling import SimpleRateThrottle

from plane.authentication.session import SAFE_METHODS, is_allowed_origin
from plane.portal.models import PortalContact, PortalLoginToken, PortalSession, PortalSettings

PORTAL_COOKIE = "portal-session"
PORTAL_COOKIE_PATH = "/api/portal/"
CSRF_HEADER = "HTTP_X_PORTAL_CSRF"


def digest(secret: str) -> str:
    return hashlib.sha256(secret.encode()).hexdigest()


def csrf_token_for(session: PortalSession) -> str:
    """The session's CSRF token: derived from the stored key hash, so it needs no storage and dies with the session."""
    return hmac.new(settings.SECRET_KEY.encode(), f"portal-csrf:{session.key_hash}".encode(), "sha256").hexdigest()


# --------------------------------------------------------------------------- the portal a request is for


def portal_for_key(key: str) -> PortalSettings | None:
    """The enabled portal at this address, or None (unknown and disabled portals look the same)."""
    if not key or len(key) > 64:
        return None
    return (
        PortalSettings.objects.filter(key=key, enabled=True, workspace__deleted_at__isnull=True)
        .select_related("workspace")
        .first()
    )


def contact_may_sign_in(contact: PortalContact) -> bool:
    """Active contact, live customer with its portal on, workspace portal on."""
    return PortalContact.objects.filter(
        pk=contact.pk,
        is_active=True,
        customer__deleted_at__isnull=True,
        customer__archived_at__isnull=True,
        customer__portal_access__enabled=True,
        customer__portal_access__deleted_at__isnull=True,
        workspace__portal_settings__enabled=True,
    ).exists()


def end_sessions(contacts=None, *, customer=None, workspace=None) -> int:
    """Delete the portal sessions (and unused sign-in links) of some contacts, a customer's, or a workspace's."""
    filters = Q()
    if contacts is not None:
        filters &= Q(contact__in=contacts)
    if customer is not None:
        filters &= Q(contact__customer=customer)
    if workspace is not None:
        filters &= Q(contact__workspace=workspace)
    deleted, _ = PortalSession.objects.filter(filters).delete()
    PortalLoginToken.objects.filter(filters, used_at__isnull=True).delete()
    return deleted


# --------------------------------------------------------------------------- sign-in links


def issue_login_token(contact: PortalContact) -> str:
    """A new single-use sign-in token for `contact`; only its hash is stored."""
    token = secrets.token_urlsafe(32)
    PortalLoginToken.objects.create(
        contact=contact,
        token_hash=digest(token),
        expires_at=timezone.now() + timedelta(minutes=settings.PORTAL_LINK_TTL_MINUTES),
    )
    return token


def redeem_login_token(portal: PortalSettings, token: str) -> PortalContact | None:
    """The contact a valid token signs in, marking the token used; None for an unknown, used, expired or foreign
    token, or a contact who may no longer sign in. Two requests racing with one token: only one wins."""
    if not isinstance(token, str) or not token or len(token) > 128:
        return None
    now = timezone.now()
    row = (
        PortalLoginToken.objects.filter(
            token_hash=digest(token), used_at__isnull=True, expires_at__gt=now, contact__workspace=portal.workspace
        )
        .select_related("contact")
        .first()
    )
    if row is None:
        return None
    # The conditional update is the single-use guarantee.
    if not PortalLoginToken.objects.filter(pk=row.pk, used_at__isnull=True).update(used_at=now):
        return None
    contact = row.contact
    if contact.deleted_at is not None or not contact_may_sign_in(contact):
        return None
    # Signing in uses up every other link the contact was sent: one sitting in an inbox can't open a second session.
    PortalLoginToken.objects.filter(contact=contact, used_at__isnull=True).exclude(pk=row.pk).delete()
    return contact


def _counted(key: str, window_seconds: int, limit: int) -> bool:
    """Count one more use of `key` in its window; False once the window holds more than `limit`."""
    cache.add(key, 0, timeout=window_seconds)
    try:
        count = cache.incr(key)
    except ValueError:
        cache.set(key, 1, timeout=window_seconds)
        count = 1
    return count <= limit


def link_allowed_for_email(email: str) -> bool:
    """At most PORTAL_LINK_LIMIT_PER_EMAIL sign-in emails (asked-for links and staff invites together) per address
    per window, counted whether or not it is registered."""
    return _counted(
        f"portal:link:email:{digest(email)}",
        settings.PORTAL_LINK_WINDOW_MINUTES * 60,
        settings.PORTAL_LINK_LIMIT_PER_EMAIL,
    )


def invite_allowed_for_workspace(workspace_id) -> bool:
    """At most PORTAL_INVITE_LIMIT_PER_HOUR invites per workspace per hour: staff can't turn the portal into a
    mass mailer to addresses they make up."""
    return _counted(f"portal:invite:workspace:{workspace_id}", 3600, settings.PORTAL_INVITE_LIMIT_PER_HOUR)


class PortalLinkIpThrottle(SimpleRateThrottle):
    """Sign-in link requests and redemptions per client IP."""

    scope = "portal_link_ip"

    def get_rate(self):
        return f"{settings.PORTAL_LINK_LIMIT_PER_IP}/{settings.PORTAL_LINK_WINDOW_MINUTES * 60}s"

    def parse_rate(self, rate):
        num, period = rate.split("/")
        return int(num), int(period.rstrip("s"))

    def get_cache_key(self, request, view):
        return self.cache_format % {"scope": self.scope, "ident": self.get_ident(request)}


class PortalReadThrottle(SimpleRateThrottle):
    """Everything else a signed-in contact does, per contact (or per IP before sign-in). Per contact, not per
    session: signing in again doesn't buy a fresh budget."""

    scope = "portal"
    rate = "120/minute"

    def get_cache_key(self, request, view):
        principal = getattr(request, "user", None)
        if isinstance(principal, PortalPrincipal):
            ident = f"contact:{principal.contact.pk}"
        else:
            ident = self.get_ident(request)
        return self.cache_format % {"scope": self.scope, "ident": ident}


class PortalWriteThrottle(PortalReadThrottle):
    """New requests, comments and files, per contact."""

    scope = "portal_write"
    rate = "20/minute"

    def allow_request(self, request, view):
        if request.method in SAFE_METHODS:
            return True
        return super().allow_request(request, view)


# --------------------------------------------------------------------------- sessions


LAST_SEEN_RESOLUTION = timedelta(minutes=1)


def idle_limit() -> timedelta:
    return timedelta(minutes=settings.PORTAL_SESSION_IDLE_MINUTES)


def session_idle(session: PortalSession, now) -> bool:
    """No request for PORTAL_SESSION_IDLE_MINUTES (on top of the PORTAL_SESSION_HOURS absolute lifetime)."""
    return now - (session.last_seen_at or session.created_at) > idle_limit()


def request_allowed_for_contact(contact: PortalContact) -> bool:
    """At most PORTAL_REQUESTS_PER_CONTACT_PER_HOUR new requests per contact per hour, whatever their sessions."""
    return _counted(f"portal:requests:contact:{contact.pk}", 3600, settings.PORTAL_REQUESTS_PER_CONTACT_PER_HOUR)


def start_session(contact: PortalContact, request) -> tuple[PortalSession, str]:
    key = secrets.token_urlsafe(32)
    now = timezone.now()
    session = PortalSession.objects.create(
        contact=contact,
        key_hash=digest(key),
        expires_at=now + timedelta(hours=settings.PORTAL_SESSION_HOURS),
        last_seen_at=now,
        user_agent=(request.META.get("HTTP_USER_AGENT") or "")[:255],
    )
    PortalContact.objects.filter(pk=contact.pk).update(last_login_at=now)
    return session, key


def set_session_cookie(response, request, key: str, expires_at) -> None:
    response.set_cookie(
        PORTAL_COOKIE,
        key,
        max_age=int((expires_at - timezone.now()).total_seconds()),
        path=PORTAL_COOKIE_PATH,
        domain=settings.SESSION_COOKIE_DOMAIN,
        secure=bool(settings.SESSION_COOKIE_SECURE or request.is_secure()),
        httponly=True,
        samesite="Lax",
    )


def clear_session_cookie(response) -> None:
    response.delete_cookie(
        PORTAL_COOKIE, path=PORTAL_COOKIE_PATH, domain=settings.SESSION_COOKIE_DOMAIN, samesite="Lax"
    )


@dataclass(frozen=True)
class PortalPrincipal:
    """`request.user` on portal endpoints. Not a Plane user: nothing that expects one can be handed it."""

    contact: PortalContact
    portal: PortalSettings

    is_authenticated = True
    is_anonymous = False
    is_bot = False
    # Plane's request logging reads `request.user.id`; a contact has no Plane user id.
    id = None

    @property
    def pk(self):
        return None


class PortalSessionAuthentication(BaseAuthentication):
    """The portal cookie, and nothing else. Tied to the portal in the URL: a session for one workspace's portal is
    refused by another's."""

    def authenticate(self, request):
        key = request.COOKIES.get(PORTAL_COOKIE)
        if not key:
            return None
        portal = portal_for_key(request.parser_context["kwargs"].get("portal_key", ""))
        if portal is None:
            raise AuthenticationFailed("Not signed in.")
        now = timezone.now()
        session = (
            PortalSession.objects.filter(key_hash=digest(key), expires_at__gt=now, contact__workspace=portal.workspace)
            .select_related("contact", "contact__customer")
            .first()
        )
        if session is None or session.contact.deleted_at is not None or not contact_may_sign_in(session.contact):
            raise AuthenticationFailed("Not signed in.")
        if session_idle(session, now):
            # Unused for too long: ended for good, not just refused this time.
            PortalSession.objects.filter(pk=session.pk).delete()
            raise AuthenticationFailed("Not signed in.")
        self.enforce_csrf(request, session)
        # Written at most once a minute, so the idle sign-out can come up to a minute early.
        if session.last_seen_at is None or now - session.last_seen_at > LAST_SEEN_RESOLUTION:
            PortalSession.objects.filter(pk=session.pk).update(last_seen_at=now)
        return PortalPrincipal(contact=session.contact, portal=portal), session

    def authenticate_header(self, request):
        return "Portal"

    @staticmethod
    def enforce_csrf(request, session: PortalSession) -> None:
        if request.method in SAFE_METHODS:
            return
        if not is_allowed_origin(request):
            raise PermissionDenied("CSRF Failed: origin not allowed")
        sent = request.META.get(CSRF_HEADER, "")
        if not sent or not hmac.compare_digest(sent, csrf_token_for(session)):
            raise PermissionDenied("CSRF Failed: missing or wrong X-Portal-CSRF header")
