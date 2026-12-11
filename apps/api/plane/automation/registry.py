# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""The registries of trigger types and action types: what a rule may use, and the JSON schema of each one's config.

A new trigger or action is a subclass registered here, so later features (scheduled agents, GitHub link-back, SLA
escalation) add theirs without touching the engine:

    @register_action
    class RunAgent(ActionType):
        key = "run_agent"
        label = "Run an agent"
        schema = {...}

        def clean(self, config, scope): ...   # targets in the rule's workspace / project; returns the config to store
        def run(self, ctx, config): ...       # does the work as the Automation bot; returns what to log

`GET .../automation-types/` serves both registries with their schemas, for the web app's rule builder and for agents.
Config is checked against the schema first (`jsonschema`), then by `clean`, which the engine calls again just before
running, as a state, label or channel it names may be gone by then.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any, ClassVar

from jsonschema import Draft202012Validator

if TYPE_CHECKING:
    from plane.automation.engine import ActionContext

__all__ = [
    "ACTIONS",
    "TRIGGERS",
    "ActionType",
    "ConfigError",
    "RuleScopeContext",
    "TriggerType",
    "check_schema",
    "register_action",
    "register_trigger",
]


class ConfigError(Exception):
    """`errors` maps a place in the config (`state_id`, `label_ids[1]`, or `""` for the whole) to what is wrong."""

    def __init__(self, errors: dict[str, str] | str):
        if isinstance(errors, str):
            errors = {"": errors}
        super().__init__("; ".join(f"{k}: {v}" if k else v for k, v in errors.items()))
        self.errors = errors


@dataclass
class RuleScopeContext:
    """What a rule may reach: its workspace, its project (None for a workspace rule), and who is saving it."""

    workspace: Any
    project: Any = None
    user: Any = None
    # True when saving through an agent session token; such callers may not add `sensitive` or `agent_session_locked`
    # actions.
    agent_session: bool = False
    # The previous version of the rule's actions, so write-only secrets can be kept on update.
    previous_actions: list = field(default_factory=list)
    # True when the engine checks a stored config just before running it (not a person saving it): checks about who
    # saves the rule are skipped, and what is checked on sending (a webhook's address) is left to the sending.
    runtime: bool = False

    @property
    def is_workspace_rule(self) -> bool:
        return self.project is None


def check_schema(schema: dict, config: Any) -> None:
    """Raise `ConfigError` with one message per place that does not fit `schema`."""
    errors = {}
    for error in sorted(Draft202012Validator(schema).iter_errors(config), key=lambda e: list(e.absolute_path)):
        path = ""
        for part in error.absolute_path:
            path += f"[{part}]" if isinstance(part, int) else (f".{part}" if path else str(part))
        errors.setdefault(path, error.message)
    if errors:
        raise ConfigError(errors)


class _Type:
    key: ClassVar[str] = ""
    label: ClassVar[str] = ""
    description: ClassVar[str] = ""
    schema: ClassVar[dict] = {"type": "object", "properties": {}, "additionalProperties": False}
    # Which rule scopes may use it.
    scopes: ClassVar[tuple[str, ...]] = ("project", "workspace")

    def clean(self, config: dict, scope: RuleScopeContext) -> dict:
        """Check what the config names against the rule's scope; return the config to store."""
        return config

    def validate(self, config: Any, scope: RuleScopeContext) -> dict:
        if config is None:
            config = {}
        check_schema(self.schema, config)
        if ("workspace" if scope.is_workspace_rule else "project") not in self.scopes:
            raise ConfigError(
                f"'{self.key}' cannot be used in a {'workspace' if scope.is_workspace_rule else 'project'} rule."
            )
        return self.clean(dict(config), scope)

    @classmethod
    def describe(cls) -> dict:
        return {
            "key": cls.key,
            "label": cls.label,
            "description": cls.description,
            "scopes": list(cls.scopes),
            "config_schema": cls.schema,
        }


class TriggerType(_Type):
    # The event kinds (`plane.automation.events`) it listens to; empty for schedule and manual.
    events: ClassVar[tuple[str, ...]] = ()
    # Whether its events are about one work item, so the rule's conditions and work item actions have one.
    provides_work_item: ClassVar[bool] = True

    def matches(self, config: dict, event: dict) -> bool:
        return True

    @classmethod
    def describe(cls) -> dict:
        return {**super().describe(), "provides_work_item": cls.provides_work_item}


class ActionType(_Type):
    # Acts on the run's work item, so the trigger (or an earlier create_work_item action) must provide one.
    needs_work_item: ClassVar[bool] = False
    # Needs one only when its config has these values (`{"output": "work_item_comment"}`), when not always.
    needs_work_item_when: ClassVar[dict | None] = None
    # Makes a work item the later actions act on (create_work_item).
    provides_work_item: ClassVar[bool] = False
    # Sends data out of the CRM; an agent session may not add one (`AGENT_SESSION_NOT_ALLOWED`).
    sensitive: ClassVar[bool] = False
    # Acts with the rule owner's rights rather than the bot's (start_coding_job). Whoever changes what such a rule
    # does becomes its owner, so nobody can make a rule act as someone else (`services.update_rule`).
    acts_as_owner: ClassVar[bool] = False
    # Leaves work going later, unattended, with the owner's rights (run_agent_task). An agent session may not add or
    # change one, nor change when a rule that has one runs, nor switch such a rule on (`AGENT_SESSION_NOT_ALLOWED`):
    # otherwise an agent could leave behind an agent that keeps working as its person. `sensitive` actions are locked
    # the same way (`locked_for_agent_sessions`).
    agent_session_locked: ClassVar[bool] = False

    @classmethod
    def locked_for_agent_sessions(cls) -> bool:
        return cls.sensitive or cls.agent_session_locked

    def needs_work_item_for(self, config: Any) -> bool:
        """Whether the action, set up as `config`, acts on the run's work item."""
        if self.needs_work_item:
            return True
        when = self.needs_work_item_when
        return bool(when) and isinstance(config, dict) and all(config.get(key) == value for key, value in when.items())

    def run(self, ctx: ActionContext, config: dict) -> dict:
        raise NotImplementedError

    def after_run(self, run, entry: dict) -> None:
        """Called once the run has finished or is waiting, for each of this type's actions that succeeded and left
        work going (`"pending": true` in its detail): a run_agent_task's session starts only then, so its answer
        never races the run that started it."""

    def plan(self, ctx: ActionContext, config: dict) -> str:
        """What the action would do, for a dry run. Must not change anything."""
        return self.label

    def public_config(self, config: dict) -> dict:
        """The config as the API shows it: write-only secrets left out."""
        return config

    @classmethod
    def describe(cls) -> dict:
        return {
            **super().describe(),
            "needs_work_item": cls.needs_work_item,
            "needs_work_item_when": cls.needs_work_item_when,
            "provides_work_item": cls.provides_work_item,
            "sensitive": cls.sensitive,
            "acts_as_owner": cls.acts_as_owner,
            "agent_session_locked": cls.locked_for_agent_sessions(),
        }


TRIGGERS: dict[str, TriggerType] = {}
ACTIONS: dict[str, ActionType] = {}


def register_trigger(cls):
    TRIGGERS[cls.key] = cls()
    return cls


def register_action(cls):
    ACTIONS[cls.key] = cls()
    return cls
