# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""The portal's own endpoints, under /api/portal/<portal key>/, for contacts signed in with a portal session.

These are the only endpoints that accept the portal session, and they accept nothing else: no Plane session, no
personal access token. Everything is scoped to the signed-in contact's customer, and an id from anywhere else is the
same 404 as an id that doesn't exist.
"""

from django.db import transaction
from django.http import HttpResponseRedirect
from rest_framework import status
from rest_framework.exceptions import NotFound, PermissionDenied
from rest_framework.permissions import AllowAny, BasePermission
from rest_framework.response import Response
from rest_framework.views import APIView

from plane.authentication.session import is_allowed_origin
from plane.portal.auth import (
    PORTAL_COOKIE,
    PortalLinkIpThrottle,
    PortalPrincipal,
    PortalReadThrottle,
    PortalSessionAuthentication,
    PortalWriteThrottle,
    clear_session_cookie,
    csrf_token_for,
    digest,
    link_allowed_for_email,
    portal_for_key,
    redeem_login_token,
    request_allowed_for_contact,
    set_session_cookie,
    start_session,
)
from plane.portal.content import MAX_TEXT, MAX_TITLE, portal_html
from plane.portal.models import PortalContact, PortalSession
from plane.portal.services import (
    PortalError,
    add_contact_comment,
    attachment_download_url,
    contact_request,
    contact_requests,
    create_request,
    finish_attachment,
    primary_work_item,
    start_attachment,
    visible_attachments,
    visible_comments,
)
from plane.portal.status import request_status, request_statuses
from plane.portal.tasks import portal_name, send_login_link

GENERIC_LINK_ANSWER = {"message": "If this address is registered, we sent a sign-in link to it."}
PAGE_SIZE = 50


class IsPortalContact(BasePermission):
    def has_permission(self, request, view):
        return isinstance(request.user, PortalPrincipal)


class PortalBaseView(APIView):
    """Resolves the portal from the URL first: an unknown or disabled portal is a 404 for everyone."""

    authentication_classes = [PortalSessionAuthentication]
    permission_classes = [IsPortalContact]
    throttle_classes = [PortalReadThrottle, PortalWriteThrottle]

    def initial(self, request, *args, **kwargs):
        self.portal = portal_for_key(kwargs.get("portal_key", ""))
        if self.portal is None:
            raise NotFound("Portal not found.")
        super().initial(request, *args, **kwargs)

    def handle_exception(self, exc):
        if isinstance(exc, PortalError):
            return Response(exc.body(), status=exc.http_status)
        return super().handle_exception(exc)

    def finalize_response(self, request, response, *args, **kwargs):
        response = super().finalize_response(request, response, *args, **kwargs)
        # A contact's requests are theirs alone: never kept by a shared cache or the browser's.
        response["Cache-Control"] = "no-store, private"
        return response

    @property
    def contact(self) -> PortalContact:
        return self.request.user.contact

    def body(self) -> dict:
        return self.request.data if isinstance(self.request.data, dict) else {}


class PublicPortalView(PortalBaseView):
    """Before sign-in: no authentication at all, so not even a stale cookie gets in the way. Writes still need a
    Plane origin, so another site can't sign a visitor in (login CSRF) or send links in their name."""

    authentication_classes = []
    permission_classes = [AllowAny]

    def initial(self, request, *args, **kwargs):
        super().initial(request, *args, **kwargs)
        if request.method not in ("GET", "HEAD", "OPTIONS") and not is_allowed_origin(request):
            raise PermissionDenied("CSRF Failed: origin not allowed")


def branding(portal) -> dict:
    return {"name": portal_name(portal), "logo_url": portal.logo_url or None}


class PortalInfoEndpoint(PublicPortalView):
    throttle_classes = [PortalReadThrottle]

    def get(self, request, portal_key):
        return Response(branding(self.portal))


class PortalRequestLinkEndpoint(PublicPortalView):
    """Email a sign-in link. The answer is the same whether or not the address is a contact who may sign in, and
    the request does the same work either way: looking the address up, making the token and the email all happen
    in a background task, so neither the answer nor its timing tells them apart."""

    throttle_classes = [PortalLinkIpThrottle]

    def post(self, request, portal_key):
        email = self.body().get("email")
        if not isinstance(email, str) or "@" not in email or len(email) > 255:
            return Response({"error": "Enter your email address.", "code": "INVALID_EMAIL"}, status=400)
        email = email.strip().lower()
        if not link_allowed_for_email(email):
            # Also the same answer: a limit hit says nothing about whether the address is registered.
            return Response(GENERIC_LINK_ANSWER, status=status.HTTP_202_ACCEPTED)
        portal_id = str(self.portal.pk)
        transaction.on_commit(lambda: send_login_link.delay(portal_id, email))
        return Response(GENERIC_LINK_ANSWER, status=status.HTTP_202_ACCEPTED)


class PortalVerifyEndpoint(PublicPortalView):
    """Trade a sign-in link's token for a portal session. A POST, not the link itself, so mail scanners that open
    links don't use it up."""

    throttle_classes = [PortalLinkIpThrottle]

    def post(self, request, portal_key):
        with transaction.atomic():
            contact = redeem_login_token(self.portal, self.body().get("token"))
            if contact is None:
                return Response(
                    {"error": "This sign-in link is not valid any more. Ask for a new one.", "code": "INVALID_LINK"},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            # A new session, never the one the browser may already hold (which ends here).
            previous = request.COOKIES.get(PORTAL_COOKIE)
            if previous:
                PortalSession.objects.filter(key_hash=digest(previous)).delete()
            session, key = start_session(contact, request)
        response = Response(me_data(contact, self.portal, session))
        set_session_cookie(response, request, key, session.expires_at)
        return response


class PortalLogoutEndpoint(PublicPortalView):
    throttle_classes = [PortalReadThrottle]

    def post(self, request, portal_key):
        key = request.COOKIES.get(PORTAL_COOKIE)
        if key:
            PortalSession.objects.filter(key_hash=digest(key), contact__workspace=self.portal.workspace).delete()
        response = Response(status=status.HTTP_204_NO_CONTENT)
        clear_session_cookie(response)
        return response


def me_data(contact: PortalContact, portal, session: PortalSession) -> dict:
    return {
        "contact": {"name": contact.name, "email": contact.email},
        "customer": {"name": contact.customer.name},
        "portal": branding(portal),
        "csrf_token": csrf_token_for(session),
        "session_expires_at": session.expires_at.isoformat(),
    }


class PortalMeEndpoint(PortalBaseView):
    def get(self, request, portal_key):
        return Response(me_data(self.contact, self.portal, request.auth))


def request_data(customer_request, status_value: str, can_comment: bool | None = None) -> dict:
    data = {
        "id": str(customer_request.id),
        "title": customer_request.name,
        "status": status_value,
        "created_at": customer_request.created_at.isoformat(),
        "updated_at": customer_request.updated_at.isoformat(),
    }
    if can_comment is not None:
        data["description_html"] = portal_html(customer_request.description_html)
        data["can_comment"] = can_comment
    return data


class PortalRequestListEndpoint(PortalBaseView):
    def get(self, request, portal_key):
        try:
            offset = max(int(request.query_params.get("offset", 0)), 0)
        except ValueError:
            offset = 0
        queryset = contact_requests(self.contact).order_by("-created_at")
        total = queryset.count()
        rows = list(queryset[offset : offset + PAGE_SIZE])
        statuses = request_statuses(rows)
        return Response(
            {
                "results": [request_data(r, statuses[r.pk]) for r in rows],
                "total": total,
                "next_offset": offset + PAGE_SIZE if offset + PAGE_SIZE < total else None,
            }
        )

    def post(self, request, portal_key):
        body = self.body()
        title, description = body.get("title"), body.get("description", "")
        if not isinstance(title, str) or not title.strip():
            return Response({"error": "Give your request a title.", "code": "TITLE_REQUIRED"}, status=400)
        if len(title.strip()) > MAX_TITLE:
            return Response({"error": f"The title is at most {MAX_TITLE} characters.", "code": "TITLE_TOO_LONG"}, 400)
        if not isinstance(description, str) or len(description) > MAX_TEXT:
            return Response(
                {"error": f"The description is text of at most {MAX_TEXT} characters.", "code": "INVALID_DESCRIPTION"},
                status=400,
            )
        if not request_allowed_for_contact(self.contact):
            return Response(
                {
                    "error": "You've added as many requests as you can for now. Try again in an hour, or add to an "
                    "open request.",
                    "code": "REQUEST_LIMIT",
                },
                status=status.HTTP_429_TOO_MANY_REQUESTS,
            )
        created = create_request(self.contact, self.portal, title.strip(), description)
        return Response(
            request_data(created.customer_request, "received", created.work_item is not None),
            status=status.HTTP_201_CREATED,
        )


class PortalRequestDetailEndpoint(PortalBaseView):
    def get(self, request, portal_key, request_id):
        found = contact_request(self.contact, request_id)
        return Response(request_data(found, request_status(found), primary_work_item(found) is not None))


def comment_data(row, contact: PortalContact, portal) -> dict:
    from_customer = row.source == "portal"
    return {
        "id": str(row.comment_id),
        "body_html": portal_html(row.comment.comment_html),
        "from_customer": from_customer,
        "author_name": (row.author_name or "Customer") if from_customer else portal_name(portal),
        "mine": from_customer and row.contact_id == contact.pk,
        "created_at": row.comment.created_at.isoformat(),
    }


class PortalCommentListEndpoint(PortalBaseView):
    def get(self, request, portal_key, request_id):
        found = contact_request(self.contact, request_id)
        return Response([comment_data(row, self.contact, self.portal) for row in visible_comments(found)])

    def post(self, request, portal_key, request_id):
        found = contact_request(self.contact, request_id)
        text = self.body().get("body")
        if not isinstance(text, str) or not text.strip():
            return Response({"error": "Write a comment first.", "code": "BODY_REQUIRED"}, status=400)
        if len(text) > MAX_TEXT:
            return Response({"error": f"A comment is at most {MAX_TEXT} characters.", "code": "BODY_TOO_LONG"}, 400)
        row = add_contact_comment(self.contact, found, text)
        return Response(comment_data(row, self.contact, self.portal), status=status.HTTP_201_CREATED)


def attachment_data(row, contact: PortalContact) -> dict:
    attributes = row.asset.attributes or {}
    return {
        "id": str(row.id),
        "name": attributes.get("name") or "file",
        "type": attributes.get("type") or "",
        "size": row.asset.size,
        "author_name": row.author_name or "Customer",
        "mine": row.contact_id == contact.pk,
        "created_at": row.created_at.isoformat(),
    }


class PortalAttachmentListEndpoint(PortalBaseView):
    """Files contacts attached to a request. Adding one returns a presigned upload; the file counts once the
    upload is confirmed with a PATCH."""

    def get(self, request, portal_key, request_id):
        found = contact_request(self.contact, request_id)
        return Response([attachment_data(row, self.contact) for row in visible_attachments(found)])

    def post(self, request, portal_key, request_id):
        found = contact_request(self.contact, request_id)
        body = self.body()
        attachment, upload = start_attachment(
            self.contact, found, body.get("name"), body.get("type"), body.get("size"), request
        )
        return Response(
            {"attachment": attachment_data(attachment, self.contact), "upload_data": upload},
            status=status.HTTP_201_CREATED,
        )


class PortalAttachmentDetailEndpoint(PortalBaseView):
    def patch(self, request, portal_key, request_id, attachment_id):
        found = contact_request(self.contact, request_id)
        attachment = finish_attachment(self.contact, found, attachment_id)
        return Response(attachment_data(attachment, self.contact))

    def get(self, request, portal_key, request_id, attachment_id):
        found = contact_request(self.contact, request_id)
        return HttpResponseRedirect(attachment_download_url(found, attachment_id, request))
