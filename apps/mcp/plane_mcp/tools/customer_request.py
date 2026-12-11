"""Requests raised by a customer."""

from __future__ import annotations

from typing import Any, Literal

from fastmcp import FastMCP
from plane.models.customers import (
    CreateCustomerRequest,
    CustomerRequest,
    PaginatedCustomerRequestResponse,
    UpdateCustomerRequest,
)

from plane_mcp.client import get_plane_client_context
from plane_mcp.toolkit import (
    Action,
    IdList,
    build_annotations,
    build_description,
    coerce_list,
    missing,
    opt,
    page_params,
)
from plane_mcp.tools import customer as customer_tool

NAME = "customer_request"
TITLE = "Customer requests"

ACTIONS = (
    Action("list", ("customer_id",), ("query", "cursor", "per_page"), read=True),
    Action("retrieve", ("customer_id", "request_id"), read=True),
    Action(
        "create",
        ("customer_id", "name"),
        ("description_html", "link", "workitem_ids"),
        note="workitem_ids can only be set here; change links afterwards with customer manage_workitems",
    ),
    Action(
        "update",
        ("customer_id", "request_id"),
        ("name", "description_html", "link"),
        note="only the fields you pass are changed",
    ),
    Action("delete", ("customer_id", "request_id"), destructive=True),
    Action(
        "convert",
        ("customer_id", "request_id", "project_id"),
        ("name", "priority", "state_id"),
        note="creates a work item from the request in that project, linked through it; name defaults to the request's",
    ),
)

FOOTER = (
    "link is a URL associated with the request. workitem_ids is never echoed back -- read the "
    "links with `customer list_workitems`."
)

LEGACY = {
    "list_customer_requests": "list",
    "retrieve_customer_request": "retrieve",
    "create_customer_request": "create",
    "update_customer_request": "update",
    "delete_customer_request": "delete",
}


def register(mcp: FastMCP) -> None:
    @mcp.tool(
        name=NAME,
        description=build_description("Requests raised by a customer.", ACTIONS, FOOTER),
        annotations=build_annotations(TITLE, ACTIONS),
    )
    def customer_request(
        action: Literal["list", "retrieve", "create", "update", "delete", "convert"],
        customer_id: str = "",
        request_id: str = "",
        name: str = "",
        description_html: str = "",
        link: str = "",
        workitem_ids: IdList = "",
        project_id: str = "",
        priority: str = "",
        state_id: str = "",
        query: str = "",
        cursor: str = "",
        per_page: int = 0,
    ) -> CustomerRequest | PaginatedCustomerRequestResponse | dict[str, Any] | str | None:
        client, workspace_slug = get_plane_client_context()

        if not customer_id:
            return missing(action, "customer_id")

        requests = client.customers.requests

        if action == "list":
            return requests.list(
                workspace_slug=workspace_slug,
                customer_id=customer_id,
                params=page_params(cursor, per_page, query=query),
            )

        if action == "create":
            if not name:
                return missing(action, "name")
            return requests.create(
                workspace_slug=workspace_slug,
                customer_id=customer_id,
                data=CreateCustomerRequest(
                    name=name,
                    description_html=opt(description_html),
                    link=opt(link),
                    work_item_ids=coerce_list(workitem_ids),
                ),
            )

        if not request_id:
            return missing(action, "request_id")

        if action == "convert":
            if not project_id:
                return missing(action, "project_id")
            data = {"project_id": project_id, "name": opt(name), "priority": opt(priority), "state_id": opt(state_id)}
            return customer_tool.customer_endpoints(client).convert_request(
                workspace_slug, customer_id, request_id, {key: value for key, value in data.items() if value}
            )

        if action == "retrieve":
            return requests.retrieve(workspace_slug=workspace_slug, customer_id=customer_id, request_id=request_id)

        if action == "update":
            return requests.update(
                workspace_slug=workspace_slug,
                customer_id=customer_id,
                request_id=request_id,
                data=UpdateCustomerRequest(name=opt(name), description_html=opt(description_html), link=opt(link)),
            )

        requests.delete(workspace_slug=workspace_slug, customer_id=customer_id, request_id=request_id)
        return None
