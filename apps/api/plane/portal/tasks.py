# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""The portal's background work: sign-in emails, update emails to contacts, status checks, and cleanup.

Update emails are digests. A reply or a status change queues a `PortalNotice` per contact and schedules
`send_portal_notices` `PORTAL_NOTICE_DELAY_SECONDS` later, so changes made together go out as one email. A contact
gets at most one update email per `PORTAL_NOTICE_MIN_INTERVAL_MINUTES`; notices held back by that are sent by the
five-minute beat run once the interval has passed.
"""

from datetime import timedelta

from celery import shared_task
from celery.exceptions import Retry
from django.conf import settings
from django.core.mail import EmailMultiAlternatives, get_connection
from django.db import transaction
from django.db.models import Max, Q
from django.template.loader import render_to_string
from django.utils import timezone

from plane.license.utils.instance_value import get_email_configuration
from plane.portal.models import (
    PortalContact,
    PortalLoginToken,
    PortalNotice,
    PortalNoticeKind,
    PortalSession,
    PortalSettings,
)
from plane.utils.email import EMAIL_TASK_MAX_RETRIES, send_email_with_retry
from plane.utils.exception_logger import log_exception

STATUS_LABELS = {"received": "Received", "in_progress": "In progress", "done": "Done", "closed": "Closed"}
MAX_CONTACTS_PER_RUN = 200
MAX_ITEMS_PER_EMAIL = 20


def portal_name(portal: PortalSettings) -> str:
    return portal.display_name or portal.workspace.name


def _subject(text: str) -> str:
    """One line: a request title or portal name with a line break in it would make Django refuse the whole email
    (BadHeaderError), and the contact would silently get nothing."""
    return " ".join(text.split())[:200]


@shared_task(bind=True, max_retries=EMAIL_TASK_MAX_RETRIES)
def send_portal_email(self, to, subject, text, html):
    """Send one portal email through Plane's mail settings, retrying a failed delivery."""
    try:
        host, user, password, port, use_tls, use_ssl, sender = get_email_configuration()
        connection = get_connection(
            host=host,
            port=int(port),
            username=user,
            password=password,
            use_tls=use_tls == "1",
            use_ssl=use_ssl == "1",
        )
        message = EmailMultiAlternatives(subject=subject, body=text, from_email=sender, to=[to], connection=connection)
        message.attach_alternative(html, "text/html")
        send_email_with_retry(self, message, host)
    except Retry:
        raise
    except Exception as error:
        log_exception(error)


def login_link_email(contact: PortalContact, portal: PortalSettings, link: str, invite: bool):
    context = {
        "name": contact.name,
        "portal_name": portal_name(portal),
        "link": link,
        "minutes": settings.PORTAL_LINK_TTL_MINUTES,
        "invite": invite,
        "email": contact.email,
    }
    subject = (
        f"You're invited to the {context['portal_name']} portal"
        if invite
        else f"Your sign-in link for the {context['portal_name']} portal"
    )
    return (
        _subject(subject),
        render_to_string("emails/portal/login_link.txt", context),
        render_to_string("emails/portal/login_link.html", context),
    )


def _update_email(contact: PortalContact, portal: PortalSettings, notices, base_url):
    items = []
    for notice in notices[:MAX_ITEMS_PER_EMAIL]:
        url = f"{base_url}/portal/{portal.key}/requests/{notice.customer_request_id}" if base_url else ""
        if notice.kind == PortalNoticeKind.STATUS:
            text = f"Status is now {STATUS_LABELS.get(notice.detail, notice.detail)}"
            quote = ""
        else:
            text = "New reply"
            quote = _reply_preview(notice)
        items.append({"title": notice.customer_request.name, "text": text, "preview": quote, "url": url})
    context = {
        "name": contact.name,
        "portal_name": portal_name(portal),
        "items": items,
        "more": max(len(notices) - MAX_ITEMS_PER_EMAIL, 0),
        "portal_url": f"{base_url}/portal/{portal.key}/" if base_url else "",
        "email": contact.email,
    }
    if len(notices) == 1:
        subject = f"{items[0]['text']}: {items[0]['title']}"
    else:
        subject = f"{len(notices)} updates on your requests"
    return (
        _subject(subject),
        render_to_string("emails/portal/updates.txt", context),
        render_to_string("emails/portal/updates.html", context),
    )


def _reply_preview(notice: PortalNotice) -> str:
    """The shared comment as it reads now (it may have been edited since it was shared)."""
    if notice.portal_comment_id is None:
        return notice.detail
    from plane.portal.content import preview

    return preview(notice.portal_comment.comment.comment_html)


def _still_news(notice: PortalNotice) -> bool:
    """A reply whose comment was deleted since it was shared is not sent. (Stopping the share deletes the notice.)"""
    if notice.kind != PortalNoticeKind.REPLY or notice.portal_comment_id is None:
        return True
    comment = notice.portal_comment.comment
    return comment.deleted_at is None and comment.issue.deleted_at is None


@shared_task
def send_login_link(portal_id, email):
    """Email a sign-in link to `email` if it is a contact of this portal who may sign in; otherwise do nothing.

    The link endpoint queues this for every address it accepts, so the lookup happens here and the request does
    the same work for a registered address as for any other."""
    from plane.portal.auth import contact_may_sign_in, issue_login_token
    from plane.portal.services import portal_url

    portal = PortalSettings.objects.filter(pk=portal_id, enabled=True).select_related("workspace").first()
    if portal is None:
        return False
    contact = PortalContact.objects.filter(workspace_id=portal.workspace_id, email=email).first()
    url = portal_url(portal)
    if contact is None or not url or not contact_may_sign_in(contact):
        return False
    token = issue_login_token(contact)
    subject, text, html = login_link_email(contact, portal, f"{url}verify#token={token}", False)
    send_portal_email.delay(contact.email, subject, text, html)
    return True


@shared_task
def send_portal_notices():
    """Email each contact one digest of their pending notices, if they haven't had one within the interval.

    Notices for contacts who may no longer sign in (deactivated, customer or workspace portal off) are dropped.
    """
    from plane.portal.auth import contact_may_sign_in
    from plane.portal.services import portal_base_url

    now = timezone.now()
    min_gap = timedelta(minutes=settings.PORTAL_NOTICE_MIN_INTERVAL_MINUTES)
    due_before = now - timedelta(seconds=settings.PORTAL_NOTICE_DELAY_SECONDS)
    contact_ids = list(
        PortalNotice.objects.filter(sent_at__isnull=True, created_at__lte=due_before)
        .order_by()
        .values_list("contact_id", flat=True)
        .distinct()[:MAX_CONTACTS_PER_RUN]
    )
    base_url = portal_base_url()
    sent = 0
    for contact_id in contact_ids:
        try:
            sent += _send_for_contact(contact_id, now, min_gap, due_before, base_url, contact_may_sign_in)
        except Exception as error:
            log_exception(error)
    return sent


def _send_for_contact(contact_id, now, min_gap, due_before, base_url, may_sign_in) -> int:
    with transaction.atomic():
        contact = PortalContact.objects.select_for_update(skip_locked=True).filter(pk=contact_id).first()
        if contact is None:
            return 0
        pending = PortalNotice.objects.filter(contact=contact, sent_at__isnull=True)
        if not may_sign_in(contact) or not get_email_configuration()[0]:
            pending.delete()
            return 0
        last = PortalNotice.objects.filter(contact=contact, sent_at__isnull=False).aggregate(last=Max("sent_at"))[
            "last"
        ]
        if last is not None and now - last < min_gap:
            return 0
        notices = list(
            pending.filter(created_at__lte=due_before, customer_request__deleted_at__isnull=True)
            .select_related("customer_request", "portal_comment__comment__issue")
            .order_by("created_at")
        )
        notices = [n for n in notices if _still_news(n)]
        # Several changes to one request's status: only the latest is news.
        latest_status = {}
        for notice in notices:
            if notice.kind == PortalNoticeKind.STATUS:
                latest_status[notice.customer_request_id] = notice
        notices = [n for n in notices if n.kind != PortalNoticeKind.STATUS or latest_status[n.customer_request_id] is n]
        pending.filter(created_at__lte=due_before).update(sent_at=now)
        if not notices:
            return 0
        portal = PortalSettings.objects.select_related("workspace").get(workspace_id=contact.workspace_id)
        subject, text, html = _update_email(contact, portal, notices, base_url)
        to = contact.email
        transaction.on_commit(lambda: send_portal_email.delay(to, subject, text, html))
    return 1


@shared_task
def check_portal_statuses(issue_ids):
    """Email contacts whose requests' portal status changed because these work items moved."""
    from plane.nexus.models import CustomerWorkItem
    from plane.portal.services import check_status_changes

    request_ids = list(
        CustomerWorkItem.objects.filter(issue_id__in=issue_ids, customer_request__isnull=False)
        .values_list("customer_request_id", flat=True)
        .distinct()
    )
    if request_ids:
        check_status_changes(request_ids)


@shared_task
def delete_expired_portal_logins():
    now = timezone.now()
    from plane.portal.auth import idle_limit

    PortalSession.objects.filter(Q(expires_at__lte=now) | Q(last_seen_at__lte=now - idle_limit())).delete()
    PortalLoginToken.objects.filter(expires_at__lte=now - timedelta(days=1)).delete()
    # Sent notices are only kept to space out emails.
    PortalNotice.objects.filter(sent_at__lte=now - timedelta(days=7)).delete()
