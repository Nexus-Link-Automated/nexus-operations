# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""The run_agent_task action: an agent from the registry works on a prompt, unattended, with the rule owner's rights,
and its answer is posted in a channel, a DM to the owner, or a comment on the run's work item.

The run does not wait for the agent: the action records the task (`plane.automation.agent_task`) and the run is
`waiting` until the agent's answer is posted (then `succeeded`) or the agent fails or runs out of time (`failed`).

Rights (`acts_as_owner`): the agent acts as the rule's owner, so whoever changes what such a rule does becomes its
owner, and only its owner and admins run it by hand. The owner must be an admin or member of the workspace (and of the
project, or of the work item's project) and, for a channel, in the channel: when the rule is saved (as the person
saving it) and again when it runs and when the answer comes back.

Not `sensitive`: every target is inside the workspace, posted as the Automation bot where the owner may read anyway.
The agent's tools are the owner's own Plane tools, at most "ask for writes" with every write refused, and its AI
provider is the one the instance admin set up for every agent.

But `agent_session_locked`: an agent session (an in-app agent working with its person's token) may not add or change
this action, change when a rule that has one runs, or switch such a rule on. Otherwise an agent could leave behind an
agent that keeps working, unattended, with its person's rights, long after the session that set it up has ended.
"""

from plane.automation import agent_task
from plane.automation.exceptions import ActionFailed
from plane.automation.models import AgentTaskOutput
from plane.automation.registry import ActionType, ConfigError, register_action
from plane.automation.triggers import UUID


@register_action
class RunAgentTask(ActionType):
    key = "run_agent_task"
    label = "Run an agent"
    description = (
        "An agent (agent_id, from `agents`) works on prompt ({{variables}} allowed) with the rule owner's rights, "
        "unattended, for up to max_minutes (default 10, at most 60). permission_level: read_only, or ask_writes "
        "(every write it tries is refused and listed under its answer as a proposed change). output: channel "
        "(channel_id, one the owner is in; only the project's members read it there), owner_dm, or work_item_comment. "
        "The run waits for the answer. Agent sessions cannot add or change it, nor change when its rule runs."
    )
    acts_as_owner = True
    sensitive = False
    agent_session_locked = True
    needs_work_item_when = {"output": AgentTaskOutput.WORK_ITEM_COMMENT.value}
    schema = {
        "type": "object",
        "properties": {
            "agent_id": UUID,
            "prompt": {"type": "string", "minLength": 1, "maxLength": agent_task.MAX_PROMPT},
            "permission_level": {"type": "string", "enum": list(agent_task.LEVELS)},
            "output": {"type": "string", "enum": [choice.value for choice in AgentTaskOutput]},
            "channel_id": UUID,
            "max_minutes": {"type": "integer", "minimum": 1, "maximum": agent_task.MAX_MINUTES},
        },
        "required": ["agent_id", "prompt", "permission_level", "output"],
        "additionalProperties": False,
    }

    def clean(self, config, scope):
        errors = {}
        if agent_task.available_agent(config["agent_id"]) is None and not scope.runtime:
            errors["agent_id"] = "Not an enabled agent."
        if config["output"] == AgentTaskOutput.CHANNEL:
            channel = (
                agent_task.open_channel(config.get("channel_id"), scope.workspace) if "channel_id" in config else None
            )
            if "channel_id" not in config:
                errors["channel_id"] = "Choose the channel to post in."
            elif channel is None:
                errors["channel_id"] = "Not an open channel of this workspace."
            elif not scope.runtime and scope.user is not None and not agent_task.in_channel(channel, scope.user):
                errors["channel_id"] = "You can only choose a channel you are in: the agent's answer is posted there."
        else:
            config.pop("channel_id", None)
        if not scope.runtime and scope.user is not None:
            refusal = agent_task.owner_refusal(scope.user, scope.workspace, scope.project)
            if refusal:
                errors[""] = (
                    "Only an admin or member who can run agents here can add this action: the agent runs as you."
                )
        if errors:
            raise ConfigError(errors)
        config.setdefault("max_minutes", agent_task.DEFAULT_MAX_MINUTES)
        return config

    def _checks(self, ctx, config):
        """The agent and the owner as they are now, or ActionFailed with why the agent cannot run."""
        agent = agent_task.available_agent(config["agent_id"])
        if agent is None:
            raise ActionFailed("The agent is disabled or was removed from the registry.")
        owner = ctx.rule.owner
        project = ctx.issue.project if ctx.issue is not None else ctx.rule.project
        refusal = agent_task.owner_refusal(owner, ctx.workspace, project) or agent_task.target_refusal(
            config["output"], config.get("channel_id"), owner, ctx.workspace, ctx.issue
        )
        if refusal:
            raise ActionFailed(refusal)
        if not agent_task.bridge_configured():
            raise ActionFailed("Agents are not set up on this server (the agent bridge is not configured).")
        return agent, owner

    def run(self, ctx, config):
        from plane.automation.engine import RetryableActionError

        agent, owner = self._checks(ctx, config)
        budget = agent_task.check_agent_budget(owner, ctx.workspace)
        if budget:
            raise ActionFailed(f"{budget} (AGENT_BUDGET_EXCEEDED)")
        busy = agent_task.concurrency_refusal(ctx.rule, ctx.run)
        if busy == "rule":
            raise ActionFailed("This rule's previous agent task is still running.")
        if busy == "workspace":
            raise RetryableActionError("The workspace already has as many agent tasks running as it may.")
        task = agent_task.record(ctx, config, agent, owner)
        return agent_task.task_detail(task)

    def after_run(self, run, entry):
        task_id = (entry.get("detail") or {}).get("agent_task_id")
        if task_id:
            agent_task.queue_start(task_id)

    def plan(self, ctx, config):
        agent, owner = self._checks(ctx, config)
        budget = agent_task.check_agent_budget(owner, ctx.workspace)
        if budget:
            raise ActionFailed(budget)
        if config["output"] == AgentTaskOutput.CHANNEL:
            channel = agent_task.open_channel(config.get("channel_id"), ctx.workspace)
            where = f"in #{channel.name}"
        elif config["output"] == AgentTaskOutput.OWNER_DM:
            where = f"in a DM to {owner.display_name}"
        else:
            where = "as a comment on the work item"
        level = "read only" if config["permission_level"] == agent_task.LEVEL_READ_ONLY else "proposing changes"
        prompt = agent_task.render_prompt(ctx, config)[:200]
        return (
            f"Run {agent.name} as {owner.display_name} ({level}, up to {config.get('max_minutes')} min) and post its "
            f"answer {where}: {prompt}"
        )
