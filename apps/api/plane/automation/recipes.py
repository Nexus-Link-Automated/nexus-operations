# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Ready-made rules ("recipes") to start from in the rule builder: a schedule and an agent task.

They are fixed definitions served with the types (`GET .../automation-types/`, `recipes`), never stored: picking one
fills the builder (or an agent's `create` call), and the person fills in what only they can choose (`to_fill`: the
agent and the channel) before saving. The schedule is in the workspace's time zone.
"""

from plane.automation.agent_task import DEFAULT_MAX_MINUTES, LEVEL_READ_ONLY

_AGENT_ID = "actions[0].config.agent_id"
_CHANNEL_ID = "actions[0].config.channel_id"

INTAKE_TRIAGE_PROMPT = """Review the work items in the intake of the project {{project.name}} ({{project.identifier}}) \
that arrived since the last working day and are still pending.

For each one give: its title and link, a one-line summary, the labels and priority you suggest (only labels the \
project already has), and whether it looks like a duplicate of an existing work item (name it).

Start with a one-line count. If nothing new arrived, say so in one line."""

WEEKLY_STATUS_PROMPT = """Write the weekly status of the project {{project.name}} ({{project.identifier}}) for the \
seven days up to {{now.date}}.

Sections: Done (work items completed in those days), In progress (started and still open, with who is on them), and \
Blocked or at risk (blocked, overdue, or not updated for a week while started). Link each work item by its key. End \
with three bullet points a lead should look at first."""

STALE_SWEEP_PROMPT = """List the open work items of the project {{project.name}} ({{project.identifier}}) that nobody \
has updated for 14 days or more (not completed or cancelled).

Group them by assignee (unassigned last). For each: key, title, state, days since the last update, and a short nudge: \
the next step, or whether it should be closed. If there are none, say so in one line."""


def _agent_action(prompt: str) -> dict:
    return {
        "type": "run_agent_task",
        "config": {
            "prompt": prompt,
            "permission_level": LEVEL_READ_ONLY,
            "output": "channel",
            "max_minutes": DEFAULT_MAX_MINUTES,
        },
    }


RECIPES = (
    {
        "key": "morning_intake_triage",
        "name": "Morning intake triage",
        "description": (
            "Weekdays at 08:00, an agent reviews the new intake items and posts a summary with suggested labels and "
            "priorities in a channel."
        ),
        "scopes": ["project"],
        "rule": {
            "name": "Morning intake triage",
            "trigger_type": "schedule",
            "trigger_config": {"cron": "0 8 * * 1-5"},
            "conditions": {},
            "actions": [_agent_action(INTAKE_TRIAGE_PROMPT)],
        },
        "to_fill": [_AGENT_ID, _CHANNEL_ID],
    },
    {
        "key": "weekly_project_status",
        "name": "Weekly project status",
        "description": (
            "Mondays at 09:00, an agent posts last week's done, in-progress and blocked work items in a channel."
        ),
        "scopes": ["project"],
        "rule": {
            "name": "Weekly project status",
            "trigger_type": "schedule",
            "trigger_config": {"cron": "0 9 * * 1"},
            "conditions": {},
            "actions": [_agent_action(WEEKLY_STATUS_PROMPT)],
        },
        "to_fill": [_AGENT_ID, _CHANNEL_ID],
    },
    {
        "key": "stale_item_sweep",
        "name": "Stale item sweep",
        "description": (
            "Every day at 09:30, an agent lists the open work items nobody touched for 14 days, with a nudge for each, "
            "in a channel. Change the number of days in the prompt."
        ),
        "scopes": ["project"],
        "rule": {
            "name": "Stale item sweep",
            "trigger_type": "schedule",
            "trigger_config": {"cron": "30 9 * * *"},
            "conditions": {},
            "actions": [_agent_action(STALE_SWEEP_PROMPT)],
        },
        "to_fill": [_AGENT_ID, _CHANNEL_ID],
    },
)


def recipes_for(workspace) -> list[dict]:
    """The recipes, with their schedules in the workspace's time zone."""
    zone = getattr(workspace, "timezone", None) or "UTC"
    served = []
    for recipe in RECIPES:
        rule = {**recipe["rule"], "trigger_config": {**recipe["rule"]["trigger_config"], "timezone": zone}}
        rule["actions"] = [{"type": a["type"], "config": dict(a["config"])} for a in recipe["rule"]["actions"]]
        served.append({**recipe, "rule": rule, "scopes": list(recipe["scopes"]), "to_fill": list(recipe["to_fill"])})
    return served
