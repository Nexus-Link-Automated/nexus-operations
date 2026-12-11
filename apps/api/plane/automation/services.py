# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Checking and saving rules. The views check who may; this checks what the rule says."""

from django.db import transaction

from plane.automation import actions as _actions  # noqa: F401  (registers the action types)
from plane.automation import conditions as conditions_module
from plane.automation import engine
from plane.automation.exceptions import Forbidden, InvalidRule
from plane.automation.models import AutomationRule
from plane.automation.registry import ACTIONS, TRIGGERS, ConfigError, RuleScopeContext

MAX_ACTIONS = 20
MAX_RULES_PER_SCOPE = 100

DEFINITION_FIELDS = ("trigger_type", "trigger_config", "conditions", "actions")


def _prefixed(prefix: str, errors: dict) -> dict:
    return {(f"{prefix}.{key}" if key else prefix): value for key, value in errors.items()}


def check_definition(trigger_type, trigger_config, conditions, actions, scope: RuleScopeContext) -> dict:
    """The rule's trigger, conditions and actions as they will be stored, or InvalidRule with every problem."""
    errors: dict[str, str] = {}
    cleaned: dict = {"trigger_type": trigger_type, "conditions": {}, "actions": []}

    trigger = TRIGGERS.get(trigger_type)
    if trigger is None:
        errors["trigger_type"] = f"Unknown trigger. Use one of {', '.join(TRIGGERS)}."
    else:
        try:
            cleaned["trigger_config"] = trigger.validate(trigger_config or {}, scope)
        except ConfigError as error:
            errors.update(_prefixed("trigger_config", error.errors))

    try:
        cleaned["conditions"] = conditions_module.validate(conditions)
    except ConfigError as error:
        errors.update(_prefixed("conditions", error.errors))
    if trigger is not None and not trigger.provides_work_item and _uses_work_item(cleaned["conditions"]):
        errors.setdefault("conditions", "This trigger has no work item to compare.")
    customer_fields = conditions_module.fields_used(cleaned["conditions"]) & conditions_module.CUSTOMER_FIELDS
    if scope.project is not None and customer_fields:
        errors.setdefault(
            "conditions",
            f"{', '.join(sorted(customer_fields))}: customer data is for workspace admins; use a workspace rule.",
        )

    if not isinstance(actions, list) or not actions:
        errors["actions"] = "Give at least one action."
        actions = []
    elif len(actions) > MAX_ACTIONS:
        errors["actions"] = f"At most {MAX_ACTIONS} actions."
        actions = []
    has_item = trigger is not None and trigger.provides_work_item
    # The locked actions the rule already had, each matching at most one action sent (so none can be copied).
    kept_locked = [
        action
        for action in scope.previous_actions or []
        if isinstance(action, dict) and getattr(ACTIONS.get(action.get("type")), "agent_session_locked", False)
    ]
    for index, action in enumerate(actions):
        where = f"actions[{index}]"
        if not isinstance(action, dict) or set(action) - {"type", "config"} or "type" not in action:
            errors[where] = 'Each action is {"type": ..., "config": {...}}.'
            continue
        action_type = ACTIONS.get(action["type"])
        if action_type is None:
            errors[f"{where}.type"] = f"Unknown action. Use one of {', '.join(ACTIONS)}."
            continue
        if action_type.sensitive and scope.agent_session and not _unchanged(action, scope.previous_actions):
            raise Forbidden(
                f"An agent session cannot add or change a '{action_type.key}' action.", code="AGENT_SESSION_NOT_ALLOWED"
            )
        if action_type.needs_work_item_for(action.get("config")) and not has_item:
            errors[where] = (
                f"'{action_type.key}' needs a work item: this trigger has none (add create_work_item before it)."
            )
            continue
        raw = action.get("config") or {}
        if isinstance(raw, dict):
            # What the API shows of a write-only secret, sent back unchanged by an edit form.
            raw = {key: value for key, value in raw.items() if key != "has_secret"}
        try:
            config = action_type.validate(raw, scope)
        except ConfigError as error:
            errors.update(_prefixed(f"{where}.config", error.errors))
            continue
        if action_type.agent_session_locked and scope.agent_session:
            # Compared as stored, once checked: an edit form sends an untouched action back as it was.
            same = next(
                (old for old in kept_locked if old.get("type") == action_type.key and old.get("config") == config), None
            )
            if same is None:
                raise Forbidden(
                    f"An agent session cannot add or change a '{action_type.key}' action.",
                    code="AGENT_SESSION_NOT_ALLOWED",
                )
            kept_locked.remove(same)
        has_item = has_item or action_type.provides_work_item
        cleaned["actions"].append({"type": action_type.key, "config": config})
    if errors:
        raise InvalidRule(errors)
    return cleaned


def _uses_work_item(conditions) -> bool:
    if not conditions:
        return False
    if isinstance(conditions, dict):
        if "all" in conditions or "any" in conditions:
            return any(_uses_work_item(item) for item in conditions.get("all", conditions.get("any", [])))
        field = conditions.get("field", "")
        return not (field.startswith("event.") or field.startswith("customer_request."))
    return False


def _unchanged(action: dict, previous_actions) -> bool:
    """Whether a sensitive action is one the rule already had, untouched (no new secret, same settings)."""
    config = action.get("config") or {}
    if "secret" in config:
        return False
    for old in previous_actions or []:
        if not isinstance(old, dict) or old.get("type") != action.get("type"):
            continue
        old_config = {key: value for key, value in (old.get("config") or {}).items() if key != "secret"}
        if old_config == {key: value for key, value in config.items() if key != "has_secret"} or (
            old_config.get("url") == config.get("url")
            and old_config.get("include_work_item", True) == config.get("include_work_item", True)
        ):
            return True
    return False


def scope_for(access, request, rule: AutomationRule | None = None) -> RuleScopeContext:
    from plane.db.models.api import AGENT_SESSION_TOKEN_LABEL, APIToken

    token = getattr(request, "auth", None)
    agent_session = (
        isinstance(token, str) and APIToken.objects.filter(token=token, label=AGENT_SESSION_TOKEN_LABEL).exists()
    )
    return RuleScopeContext(
        workspace=access.workspace,
        project=access.project,
        user=request.user,
        agent_session=agent_session,
        previous_actions=list(rule.actions) if rule is not None else [],
    )


def create_rule(access, data: dict, scope: RuleScopeContext) -> AutomationRule:
    queryset = AutomationRule.objects.filter(workspace=access.workspace, project=access.project)
    if queryset.count() >= MAX_RULES_PER_SCOPE:
        raise InvalidRule(
            {"": f"At most {MAX_RULES_PER_SCOPE} rules per {'project' if access.project else 'workspace'}."}
        )
    definition = check_definition(
        data.get("trigger_type"), data.get("trigger_config"), data.get("conditions"), data.get("actions"), scope
    )
    with transaction.atomic():
        rule = AutomationRule(
            workspace=access.workspace,
            project=access.project,
            name=data["name"],
            description=data.get("description", ""),
            enabled=data.get("enabled", True),
            run_on_automation_events=data.get("run_on_automation_events", False),
            owner=access.user,
            **definition,
        )
        if "max_runs_per_hour" in data:
            rule.max_runs_per_hour = data["max_runs_per_hour"]
        rule.next_run_at = engine.schedule_next(rule)
        rule.save()
    return rule


def uses_action_flag(actions, flag: str) -> bool:
    """Whether any of `actions` is of a type with `flag` set (`sensitive`, `acts_as_owner`)."""
    return any(
        getattr(ACTIONS.get(action.get("type")), flag, False) for action in actions or [] if isinstance(action, dict)
    )


def uses_locked_action(actions) -> bool:
    """Whether any of `actions` is one an agent session may not set up (`ActionType.locked_for_agent_sessions`)."""
    return any(
        action_type is not None and action_type.locked_for_agent_sessions()
        for action_type in (ACTIONS.get(action.get("type")) for action in actions or [] if isinstance(action, dict))
    )


def update_rule(rule: AutomationRule, data: dict, scope: RuleScopeContext) -> AutomationRule:
    changed = set()
    if any(key in data for key in DEFINITION_FIELDS):
        definition = check_definition(
            data.get("trigger_type", rule.trigger_type),
            # A new trigger type starts from an empty config; the same one keeps its config unless one is sent.
            data.get(
                "trigger_config",
                rule.trigger_config if data.get("trigger_type", rule.trigger_type) == rule.trigger_type else {},
            ),
            data.get("conditions", rule.conditions),
            data.get("actions", rule.actions),
            scope,
        )
        changed = {key for key, value in definition.items() if value != getattr(rule, key)}
        # A coding job runs as the rule's owner: whoever changes what such a rule does (checked as able to start one
        # by `check_definition`) becomes its owner, so no admin can make a rule start jobs as another person.
        if (
            changed
            and scope.user is not None
            and rule.owner_id != scope.user.id
            and uses_action_flag(definition["actions"], "acts_as_owner")
        ):
            # Nor may an agent session take a rule's agent task over: it would then run unattended as the session's
            # person, set up by their agent.
            if scope.agent_session and uses_action_flag(definition["actions"], "agent_session_locked"):
                raise Forbidden(
                    "An agent session cannot take over a rule that runs an agent.", code="AGENT_SESSION_NOT_ALLOWED"
                )
            rule.owner = scope.user
        for key, value in definition.items():
            setattr(rule, key, value)
    if data.get("run_on_automation_events", rule.run_on_automation_events) != rule.run_on_automation_events:
        changed.add("run_on_automation_events")
    # An agent session may keep a rule's webhook or agent task, but not make it fire on other events: what goes out, or
    # what the agent is set off on, would change. Nor may it switch an agent task's rule on: the agent would work again
    # with its owner's rights, unattended.
    if scope.agent_session and changed - {"actions"} and uses_locked_action(rule.actions):
        raise Forbidden(
            "An agent session cannot change when a rule that sends data out or runs an agent runs.",
            code="AGENT_SESSION_NOT_ALLOWED",
        )
    if (
        scope.agent_session
        and data.get("enabled") is True
        and not rule.enabled
        and uses_action_flag(rule.actions, "agent_session_locked")
    ):
        raise Forbidden(
            "An agent session cannot switch on a rule that runs an agent.", code="AGENT_SESSION_NOT_ALLOWED"
        )
    for key in ("name", "description", "enabled", "run_on_automation_events", "max_runs_per_hour"):
        if key in data:
            setattr(rule, key, data[key])
    with transaction.atomic():
        rule.next_run_at = engine.schedule_next(rule)
        rule.save()
    return rule


def draft_rule(access, data: dict, scope: RuleScopeContext) -> AutomationRule:
    """An unsaved rule from a definition, for a dry run of what the builder shows."""
    definition = check_definition(
        data.get("trigger_type"), data.get("trigger_config"), data.get("conditions"), data.get("actions"), scope
    )
    rule = AutomationRule(
        workspace=access.workspace,
        project=access.project,
        name=data.get("name") or "Draft rule",
        owner=access.user,
        **definition,
    )
    return rule


def public_actions(actions) -> list:
    shown = []
    for action in actions or []:
        if not isinstance(action, dict):
            continue
        action_type = ACTIONS.get(action.get("type"))
        config = action.get("config") or {}
        shown.append(
            {"type": action.get("type"), "config": action_type.public_config(config) if action_type else config}
        )
    return shown
