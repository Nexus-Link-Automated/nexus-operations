"""Customers in the workspace, and the work items linked to them."""

from __future__ import annotations

import re
from typing import Any, Literal

from fastmcp import FastMCP
from plane.api.base_resource import BaseResource
from plane.models.customers import (
    CreateCustomer,
    Customer,
    CustomerWorkItem,
    LinkCustomerWorkItems,
    PaginatedCustomerResponse,
    UpdateCustomer,
)

from plane_mcp.client import get_plane_client_context
from plane_mcp.toolkit import (
    Action,
    IdList,
    build_annotations,
    build_description,
    coerce_list,
    membership,
    missing,
    opt,
    page_params,
)

NAME = "customer"
TITLE = "Customers"

STAGES = ("lead", "sales_qualified_lead", "contract_negotiation", "closed_won", "closed_lost")
CONTRACT_STATUSES = ("active", "pre_contract", "signed", "inactive")

ACTIONS = (
    Action("list", (), ("query", "workitem_id", "property_filter", "cursor", "per_page"), read=True),
    Action("retrieve", ("customer_id",), read=True),
    Action(
        "create",
        ("name",),
        (
            "description_html",
            "email",
            "website_url",
            "domain",
            "employees",
            "stage",
            "contract_status",
            "revenue",
            "external_source",
            "external_id",
        ),
        note="upsert: matches on external_source + external_id, else on name, so it never duplicates",
    ),
    Action(
        "update",
        ("customer_id",),
        (
            "name",
            "description_html",
            "email",
            "website_url",
            "domain",
            "employees",
            "stage",
            "contract_status",
            "revenue",
            "external_source",
            "external_id",
        ),
        note="only the fields you pass are changed",
    ),
    Action(
        "delete",
        (),
        ("customer_id", "external_source", "external_id"),
        note="address by customer_id, or by external_source plus external_id",
        destructive=True,
    ),
    Action("list_workitems", ("customer_id",), ("customer_request_id", "search"), read=True),
    Action(
        "manage_workitems",
        ("customer_id",),
        ("link_ids", "unlink_ids", "customer_request_id"),
        note=(
            "pass at least one of link_ids or unlink_ids; "
            "returns the ids added and removed; list_workitems shows the full set"
        ),
    ),
    Action("get_portal", (), ("customer_id",), read=True, note="no customer_id: the workspace portal settings"),
    Action(
        "set_portal",
        (),
        ("customer_id", "enabled", "display_name", "logo_url", "project_id"),
        note="with customer_id only enabled applies; project_id: where contacts' requests become work items",
    ),
    Action("add_contact", ("customer_id", "email"), ("name", "invite")),
    Action("update_contact", ("customer_id", "contact_id"), ("name", "enabled")),
    Action("remove_contact", ("customer_id", "contact_id"), destructive=True),
    Action("invite_contact", ("customer_id", "contact_id"), note="emails a sign-in link"),
)

FOOTER = (
    'domain is the customer\'s industry, shown as "Industry" in Plane -- the website goes in '
    f"website_url. stage renders as one of: {', '.join(STAGES)}. contract_status renders as one "
    f"of: {', '.join(CONTRACT_STATUSES)}. Both are stored free-form; anything else is kept but "
    "not displayed. revenue is annual revenue as a string. property_filter: <property_id>:<value> items "
    "(OPTION: option id), all must match. Portal: a customer's contacts sign in by email link to follow its requests."
)

LEGACY = {
    "list_customers": "list",
    "retrieve_customer": "retrieve",
    "create_customer": "create",
    "update_customer": "update",
    "delete_customer": "delete",
    "list_customer_work_items": "list_workitems",
}

LEGACY_UNMAPPED = {
    "manage_customer_work_items": "took action='link'|'unlink', which collides with the dispatch "
    "key: use manage_workitems with link_ids or unlink_ids",
}


class CustomerEndpoints(BaseResource):
    """Customer endpoints plane-sdk has no method for (shared with customer_request and customer_property)."""

    def __init__(self, config: Any) -> None:
        super().__init__(config, "/workspaces/")

    def convert_request(self, workspace_slug: str, customer_id: str, request_id: str, data: dict[str, Any]) -> Any:
        return self._post(f"{workspace_slug}/customers/{customer_id}/requests/{request_id}/convert", data)

    def delete_property_option(self, workspace_slug: str, property_id: str, option_id: str) -> None:
        self._delete(f"{workspace_slug}/customer-properties/{property_id}/options/{option_id}")

    def portal_settings(self, workspace_slug: str) -> Any:
        return self._get(f"{workspace_slug}/portal-settings")

    def update_portal_settings(self, workspace_slug: str, data: dict[str, Any]) -> Any:
        return self._patch(f"{workspace_slug}/portal-settings", data)

    def customer_portal(self, workspace_slug: str, customer_id: str) -> Any:
        return self._get(f"{workspace_slug}/customers/{customer_id}/portal")

    def update_customer_portal(self, workspace_slug: str, customer_id: str, data: dict[str, Any]) -> Any:
        return self._patch(f"{workspace_slug}/customers/{customer_id}/portal", data)

    def add_contact(self, workspace_slug: str, customer_id: str, data: dict[str, Any]) -> Any:
        return self._post(f"{workspace_slug}/customers/{customer_id}/portal/contacts", data)

    def update_contact(self, workspace_slug: str, customer_id: str, contact_id: str, data: dict[str, Any]) -> Any:
        return self._patch(f"{workspace_slug}/customers/{customer_id}/portal/contacts/{contact_id}", data)

    def remove_contact(self, workspace_slug: str, customer_id: str, contact_id: str) -> None:
        self._delete(f"{workspace_slug}/customers/{customer_id}/portal/contacts/{contact_id}")

    def invite_contact(self, workspace_slug: str, customer_id: str, contact_id: str) -> Any:
        return self._post(f"{workspace_slug}/customers/{customer_id}/portal/contacts/{contact_id}/invite", {})


# A comma starts a new filter only before "<property uuid>:"; any other comma belongs to the value ("Hello, world").
_NEXT_FILTER = re.compile(r",\s*(?=[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}:)")


def property_filters(value: Any) -> list[str] | None:
    """`property_filter` as a list of `<property_id>:<value>` items, without splitting a value at its own commas."""
    items = coerce_list(value, split=False)
    if items is None:
        return None
    return [part.strip() for item in items for part in _NEXT_FILTER.split(str(item)) if part.strip()]


def customer_endpoints(client: Any) -> CustomerEndpoints:
    return CustomerEndpoints(client.config)


PORTAL_ACTIONS = ("get_portal", "set_portal", "add_contact", "update_contact", "remove_contact", "invite_contact")


def _portal(endpoints: Any, workspace_slug: str, action: str, **p: Any) -> Any:
    """The customer portal: the workspace settings, a customer's portal switch and its contacts."""
    customer_id, contact_id = p["customer_id"], p["contact_id"]
    if action == "get_portal":
        if customer_id:
            return endpoints.customer_portal(workspace_slug, customer_id)
        return endpoints.portal_settings(workspace_slug)
    if action == "set_portal":
        if customer_id:
            if p["enabled"] is None:
                return missing(action, "enabled")
            return endpoints.update_customer_portal(workspace_slug, customer_id, {"enabled": p["enabled"]})
        data = {
            "enabled": p["enabled"],
            "display_name": opt(p["display_name"]),
            "logo_url": p["logo_url"],
            "intake_project_id": p["project_id"],
        }
        data = {key: value for key, value in data.items() if value is not None}
        if not data:
            return missing(action, "enabled, display_name, logo_url or project_id")
        return endpoints.update_portal_settings(workspace_slug, data)
    if not customer_id:
        return missing(action, "customer_id")
    if action == "add_contact":
        if not p["email"]:
            return missing(action, "email")
        data = {"email": p["email"], "name": opt(p["name"]), "invite": p["invite"] or None}
        return endpoints.add_contact(workspace_slug, customer_id, {k: v for k, v in data.items() if v is not None})
    if not contact_id:
        return missing(action, "contact_id")
    if action == "update_contact":
        data = {"name": opt(p["name"]), "is_active": p["enabled"]}
        data = {key: value for key, value in data.items() if value is not None}
        if not data:
            return missing(action, "name or enabled")
        return endpoints.update_contact(workspace_slug, customer_id, contact_id, data)
    if action == "remove_contact":
        endpoints.remove_contact(workspace_slug, customer_id, contact_id)
        return None
    return endpoints.invite_contact(workspace_slug, customer_id, contact_id)


def register(mcp: FastMCP) -> None:
    @mcp.tool(
        name=NAME,
        description=build_description("Customers in the workspace.", ACTIONS, FOOTER),
        annotations=build_annotations(TITLE, ACTIONS),
    )
    def customer(
        action: Literal[
            "list",
            "retrieve",
            "create",
            "update",
            "delete",
            "list_workitems",
            "manage_workitems",
            "get_portal",
            "set_portal",
            "add_contact",
            "update_contact",
            "remove_contact",
            "invite_contact",
        ],
        customer_id: str = "",
        customer_request_id: str = "",
        name: str = "",
        description_html: str = "",
        email: str = "",
        website_url: str = "",
        domain: str = "",
        # 0 is a real head count, so unset is None rather than the 0 sentinel.
        employees: int | None = None,
        stage: str = "",
        contract_status: str = "",
        revenue: str = "",
        link_ids: IdList = "",
        unlink_ids: IdList = "",
        search: str = "",
        query: str = "",
        workitem_id: str = "",
        property_filter: IdList = "",
        external_source: str = "",
        external_id: str = "",
        cursor: str = "",
        per_page: int = 0,
        contact_id: str = "",
        enabled: bool | None = None,
        display_name: str = "",
        logo_url: str | None = None,
        project_id: str | None = None,
        invite: bool = False,
    ) -> Customer | PaginatedCustomerResponse | list[CustomerWorkItem] | dict[str, Any] | str | None:
        client, workspace_slug = get_plane_client_context()
        customers = client.customers

        if action in PORTAL_ACTIONS:
            return _portal(
                customer_endpoints(client),
                workspace_slug,
                action,
                customer_id=customer_id,
                contact_id=contact_id,
                email=email,
                name=name,
                enabled=enabled,
                display_name=display_name,
                logo_url=logo_url,
                project_id=project_id,
                invite=invite,
            )

        if action == "list":
            return customers.list(
                workspace_slug=workspace_slug,
                params=page_params(
                    cursor,
                    per_page,
                    query=query,
                    work_item_id=workitem_id,
                    property_filter=property_filters(property_filter),
                ),
            )

        if action == "create":
            if not name:
                return missing(action, "name")
            return customers.create(
                workspace_slug=workspace_slug,
                data=CreateCustomer(
                    name=name,
                    description_html=opt(description_html),
                    email=opt(email),
                    website_url=opt(website_url),
                    domain=opt(domain),
                    employees=employees,
                    stage=opt(stage),
                    contract_status=opt(contract_status),
                    revenue=opt(revenue),
                    external_source=opt(external_source),
                    external_id=opt(external_id),
                ),
            )

        if action == "delete":
            if not customer_id and not (external_source and external_id):
                return missing(action, "customer_id (or both external_source and external_id)")
            customers.delete(
                workspace_slug=workspace_slug,
                customer_id=opt(customer_id),
                external_source=opt(external_source),
                external_id=opt(external_id),
            )
            return None

        if not customer_id:
            return missing(action, "customer_id")

        if action == "retrieve":
            return customers.retrieve(workspace_slug=workspace_slug, customer_id=customer_id)

        if action == "update":
            return customers.update(
                workspace_slug=workspace_slug,
                customer_id=customer_id,
                data=UpdateCustomer(
                    name=opt(name),
                    description_html=opt(description_html),
                    email=opt(email),
                    website_url=opt(website_url),
                    domain=opt(domain),
                    employees=employees,
                    stage=opt(stage),
                    contract_status=opt(contract_status),
                    revenue=opt(revenue),
                    external_source=opt(external_source),
                    external_id=opt(external_id),
                ),
            )

        work_items = customers.work_items

        if action == "list_workitems":
            return work_items.list(
                workspace_slug=workspace_slug,
                customer_id=customer_id,
                customer_request_id=opt(customer_request_id),
                search=opt(search),
            )

        link = coerce_list(link_ids)
        unlink = coerce_list(unlink_ids)
        if not link and not unlink:
            return missing(action, "link_ids or unlink_ids")
        if link:
            work_items.create(
                workspace_slug=workspace_slug,
                customer_id=customer_id,
                data=LinkCustomerWorkItems(work_item_ids=link),
                customer_request_id=opt(customer_request_id),
            )
        for workitem_id in unlink or []:
            # Without a request id this drops every link to the work item,
            # whichever request created it.
            work_items.delete(
                workspace_slug=workspace_slug,
                customer_id=customer_id,
                work_item_id=workitem_id,
                customer_request_id=opt(customer_request_id),
            )
        return membership(link, unlink)
