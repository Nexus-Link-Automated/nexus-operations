# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Text templates in comment, message and work item actions: `{{work_item.name}}` and the like.

Only the names in `VARIABLES` exist; anything else renders as nothing. There are no expressions, filters or loops.
Values are plain text: `to_html` escapes the rendered text into paragraphs, so a work item title can never become
markup in a comment or a message.

Customer data is for workspace admins: `customer_request.name` and `customer.name` are looked up for workspace rules
only (`events.customer_names`). In a project rule, which project admins make, they are accepted when saved and always
render as nothing.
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
    "project.identifier": "The project's identifier, such as APP",
    "workspace.name": "The workspace's name",
    "workspace.slug": "The workspace's slug, as in its links",
    "rule.name": "This rule's name",
    "actor.name": "Who made the change that set the rule off",
    "event.comment": "The new comment, as plain text (comment_added)",
    "customer_request.name": (
        "The customer request's title (customer_request_created, sla_warning, sla_breached; workspace rules only)"
    ),
    "customer.name": "The customer's name (customer_request_created, sla_warning, sla_breached; workspace rules only)",
    "github.url": "The pull request's or issue's link on GitHub (github_* triggers)",
    "github.number": "Its number on GitHub (github_* triggers)",
    "github.title": "Its title on GitHub (github_* triggers)",
    "github.repo": "The repository, as owner/name (github_* triggers)",
    "github.actor": "Who merged, reviewed or opened it on GitHub (github_* triggers)",
    "github.checks": "The failed checks' names (github_checks_failed)",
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
    from plane.automation.events import customer_names
    from plane.db.models import User

    values = {
        "rule.name": rule.name,
        "now.date": timezone.now().date().isoformat(),
        "workspace.name": rule.workspace.name,
        "workspace.slug": rule.workspace.slug,
    }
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
                "project.identifier": project.identifier,
            }
        )
    elif rule.project_id:
        values["project.name"] = rule.project.name
        values["project.identifier"] = rule.project.identifier
    actor_id = (event or {}).get("actor_id")
    if actor_id:
        actor = User.objects.filter(pk=actor_id).only("display_name", "first_name").first()
        values["actor.name"] = (actor.display_name or actor.first_name) if actor else ""
    values["event.comment"] = ((event or {}).get("comment") or {}).get("text") or ""
    values["customer_request.name"], values["customer.name"] = customer_names(rule, event)
    github = (event or {}).get("github") or {}
    values.update(
        {
            "github.url": str(github.get("url") or ""),
            "github.number": str(github.get("number") or ""),
            "github.title": str(github.get("title") or ""),
            "github.repo": str(github.get("repo") or ""),
            "github.actor": str(github.get("actor") or ""),
            "github.checks": ", ".join(str(name) for name in github.get("checks") or []),
        }
    )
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


def render(template: str, values: dict) -> str:
    return _PATTERN.sub(lambda match: str(values.get(match.group(1), "")), template or "")


def to_html(text: str) -> str:
    """Plain text as HTML paragraphs: each blank-line-separated block a <p>, single newlines as <br>."""
    blocks = [block for block in re.split(r"\n\s*\n", (text or "").strip()) if block.strip()]
    if not blocks:
        return "<p></p>"
    return "".join("<p>" + html.escape(block.strip()).replace("\n", "<br>") + "</p>" for block in blocks)
