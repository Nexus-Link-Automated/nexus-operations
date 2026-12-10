# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Text templates in comment, message and work item actions: `{{work_item.name}}` and the like.

Only the names in `VARIABLES` exist; anything else renders as nothing. There are no expressions, filters or loops.
Values are plain text: `to_html` escapes the rendered text into paragraphs, so a work item title can never become
markup in a comment or a message.
"""

import html
import re

from django.utils import timezone

__all__ = ["VARIABLES", "render", "to_html", "variables_for"]

VARIABLES = {
    "work_item.name": "The work item's title",
    "work_item.key": "Its key, such as APP-42",
    "work_item.url": "A link to it in the web app",
    "work_item.state": "Its state's name",
    "work_item.priority": "Its priority",
    "project.name": "The project's name",
    "rule.name": "This rule's name",
    "actor.name": "Who made the change that set the rule off",
    "event.comment": "The new comment, as plain text (comment_added)",
    "customer_request.name": (
        "The customer request's title (customer_request_created; sla_warning and sla_breached in workspace rules)"
    ),
    "customer.name": "The customer's name (sla_warning and sla_breached in workspace rules)",
    "sla.policy": "The SLA policy's name (sla_warning, sla_breached)",
    "sla.metric": "first response or resolution (sla_warning, sla_breached)",
    "sla.due": "When the SLA target is due, in the policy's time zone (sla_warning, sla_breached)",
    "sla.time_left": "Business time left to the target, such as 1h 05m (sla_warning)",
    "sla.overdue_by": "Business time past the target (sla_breached, when known)",
    "now.date": "Today's date (UTC)",
}

_PATTERN = re.compile(r"\{\{\s*([a-z_]+(?:\.[a-z_]+)*)\s*\}\}")
MAX_TEMPLATE = 5000


def variables_for(rule, issue, event, origin: str = "") -> dict:
    from plane.db.models import User

    values = {"rule.name": rule.name, "now.date": timezone.now().date().isoformat()}
    if issue is not None:
        project = issue.project
        values.update(
            {
                "work_item.name": issue.name,
                "work_item.key": f"{project.identifier}-{issue.sequence_id}",
                "work_item.url": (
                    f"{origin.rstrip('/')}/{issue.workspace.slug}/browse/{project.identifier}-{issue.sequence_id}/"
                    if origin
                    else ""
                ),
                "work_item.state": issue.state.name if issue.state_id else "",
                "work_item.priority": issue.priority or "none",
                "project.name": project.name,
            }
        )
    elif rule.project_id:
        values["project.name"] = rule.project.name
    actor_id = (event or {}).get("actor_id")
    if actor_id:
        actor = User.objects.filter(pk=actor_id).only("display_name", "first_name").first()
        values["actor.name"] = (actor.display_name or actor.first_name) if actor else ""
    values["event.comment"] = ((event or {}).get("comment") or {}).get("text") or ""
    request = (event or {}).get("customer_request") or {}
    values["customer_request.name"] = request.get("name") or ""
    values["customer.name"] = ((event or {}).get("customer") or {}).get("name") or ""
    if "name" not in request and request.get("id") and rule.project_id is None:
        values["customer_request.name"], values["customer.name"] = _customer_names(rule, request["id"])
    sla = (event or {}).get("sla") or {}
    values.update(
        {
            "sla.policy": sla.get("policy_name") or "",
            "sla.metric": sla.get("metric_label") or "",
            "sla.due": sla.get("due_local") or "",
            "sla.time_left": sla.get("time_left") or "",
            "sla.overdue_by": sla.get("overdue_by") or "",
        }
    )
    return values


def _customer_names(rule, request_id) -> tuple[str, str]:
    """The request's and its customer's names, looked up for a workspace rule (made by a workspace admin, who may see
    customers). SLA events carry ids only: run logs show the event to members, and project rules (made by project
    admins) must not reveal customer data, which is for workspace admins."""
    from plane.nexus.models import CustomerRequest

    row = (
        CustomerRequest.all_objects.filter(pk=request_id, workspace_id=rule.workspace_id)
        .values_list("name", "customer__name")
        .first()
    )
    return (row[0] or "", row[1] or "") if row else ("", "")


def render(template: str, values: dict) -> str:
    return _PATTERN.sub(lambda match: str(values.get(match.group(1), "")), template or "")


def to_html(text: str) -> str:
    """Plain text as HTML paragraphs: each blank-line-separated block a <p>, single newlines as <br>."""
    blocks = [block for block in re.split(r"\n\s*\n", (text or "").strip()) if block.strip()]
    if not blocks:
        return "<p></p>"
    return "".join("<p>" + html.escape(block.strip()).replace("\n", "<br>") + "</p>" for block in blocks)
