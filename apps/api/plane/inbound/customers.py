# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Matching a sender to a customer of the workspace, and opening a customer request for the intake item.

1. A customer whose email is exactly the sender's address (case-insensitive). One such customer: matched.
2. Else, a customer whose email domain, or whose website's host (without `www.`), is the sender's domain. Exactly
   one: matched. More than one: ambiguous, nothing is linked.
Public mail providers (gmail.com, outlook.com, ...) never match by domain: anyone can have an address there.
"""

from dataclasses import dataclass
from urllib.parse import urlsplit

from plane.inbound.models import CustomerMatch
from plane.nexus.models import Customer, CustomerRequest, CustomerWorkItem

# Domains anyone can sign up on: a match by domain would link strangers to whichever customer used one.
PUBLIC_DOMAINS = frozenset(
    {
        "aol.com",
        "gmail.com",
        "googlemail.com",
        "gmx.com",
        "gmx.de",
        "gmx.net",
        "hotmail.com",
        "icloud.com",
        "live.com",
        "mail.com",
        "mail.ru",
        "me.com",
        "msn.com",
        "outlook.com",
        "proton.me",
        "protonmail.com",
        "qq.com",
        "web.de",
        "yahoo.com",
        "yandex.com",
        "yandex.ru",
        "zoho.com",
    }
)


@dataclass
class Match:
    customer: Customer | None
    how: str


def _domain_of_email(value: str) -> str:
    value = (value or "").strip().lower()
    return value.rsplit("@", 1)[1] if "@" in value else ""


def _host_of_url(value: str) -> str:
    value = (value or "").strip().lower()
    if not value:
        return ""
    if "://" not in value:
        value = "//" + value
    try:
        host = urlsplit(value).hostname or ""
    except ValueError:
        return ""
    return host[4:] if host.startswith("www.") else host


def match_customer(workspace_id, sender_email: str) -> Match:
    sender_email = (sender_email or "").strip().lower()
    if "@" not in sender_email:
        return Match(None, CustomerMatch.NONE)
    customers = Customer.objects.filter(workspace_id=workspace_id, archived_at__isnull=True)
    exact = list(customers.filter(email__iexact=sender_email)[:2])
    if len(exact) == 1:
        return Match(exact[0], CustomerMatch.EMAIL)
    if len(exact) > 1:
        return Match(None, CustomerMatch.AMBIGUOUS)
    domain = _domain_of_email(sender_email)
    if not domain or domain in PUBLIC_DOMAINS:
        return Match(None, CustomerMatch.NONE)
    candidates = customers.filter(email__iendswith=f"@{domain}") | customers.filter(website_url__icontains=domain)
    found = {
        customer.id: customer
        for customer in candidates.only("id", "name", "email", "website_url", "workspace_id")
        if _domain_of_email(customer.email) == domain or _host_of_url(customer.website_url) == domain
    }
    if len(found) == 1:
        return Match(next(iter(found.values())), CustomerMatch.DOMAIN)
    if len(found) > 1:
        return Match(None, CustomerMatch.AMBIGUOUS)
    return Match(None, CustomerMatch.NONE)


def open_request(customer: Customer, issue, name: str, description_html: str, link: str = "") -> CustomerRequest:
    """A customer request for the intake item, linked to it as the customer screens link a converted request."""
    request = CustomerRequest.objects.create(
        workspace_id=customer.workspace_id,
        customer=customer,
        name=(name or "").strip()[:255] or "(no subject)",
        description_html=description_html or "<p></p>",
        link=link or None,
    )
    CustomerWorkItem.objects.create(
        workspace_id=customer.workspace_id, customer=customer, customer_request=request, issue=issue
    )
    return request
