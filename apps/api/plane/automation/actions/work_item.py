# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Actions on work items: set state, priority, assignees, labels or due date, add a comment, create a work item.

Each change goes through the public API's serializers and the same `issue_activity` and `model_activity` tasks as a
public-API request, as the workspace's Automation bot, so it shows in the activity feed, notifies subscribers, fires
webhooks and reaches the chat project feed like any other change. Each carries the run's `automation` marker, so the
rules it sets off know it came from a rule (`plane.automation.engine` guards).
"""

import json
from datetime import date, timedelta

from django.core.serializers.json import DjangoJSONEncoder
from django.db import transaction
from django.utils import timezone
from rest_framework import serializers as drf_serializers

from plane.automation.exceptions import ActionFailed
from plane.automation.registry import ActionType, ConfigError, register_action
from plane.automation.templates import MAX_TEMPLATE, render, to_html
from plane.automation.triggers import STATE_GROUPS, UUID

PRIORITIES = ["none", "low", "medium", "high", "urgent"]
MODES = {"type": "string", "enum": ["add", "remove", "set"]}
MAX_IDS = 20


def _ids():
    # Empty only with mode "set", which then clears them all (`_Members.clean`).
    return {"type": "array", "items": UUID, "maxItems": MAX_IDS, "uniqueItems": True}


def _error_text(error) -> str:
    detail = getattr(error, "detail", error)
    if isinstance(detail, dict):
        return "; ".join(f"{key}: {_error_text(value)}" for key, value in detail.items())
    if isinstance(detail, list):
        return "; ".join(_error_text(item) for item in detail)
    return str(detail)


def _key(issue) -> str:
    return f"{issue.project.identifier}-{issue.sequence_id}"


def _queue_update(issue, requested: dict, current_instance: str, ctx) -> None:
    from plane.bgtasks.issue_activities_task import issue_activity
    from plane.bgtasks.webhook_task import model_activity

    bot_id = str(ctx.bot.id)
    marker = ctx.marker()
    slug = issue.workspace.slug
    origin = ctx.origin

    def queue():
        issue_activity.delay(
            type="issue.activity.updated",
            requested_data=json.dumps(requested, cls=DjangoJSONEncoder),
            actor_id=bot_id,
            issue_id=str(issue.id),
            project_id=str(issue.project_id),
            current_instance=current_instance,
            epoch=int(timezone.now().timestamp()),
            notification=True,
            subscriber=False,
            origin=origin,
            automation=marker,
        )
        model_activity.delay(
            model_name="issue",
            model_id=str(issue.id),
            requested_data=requested,
            current_instance=current_instance,
            actor_id=bot_id,
            slug=slug,
            origin=origin,
        )

    transaction.on_commit(queue)


def update_work_item(ctx, data: dict) -> dict:
    """PATCH the run's work item the way the public API does, as the bot. Returns what changed."""
    from plane.api.serializers import IssueSerializer

    issue = ctx.issue
    current = IssueSerializer(issue).data
    current_instance = json.dumps(current, cls=DjangoJSONEncoder)
    serializer = IssueSerializer(
        issue, data=data, context={"project_id": issue.project_id, "workspace_id": issue.workspace_id}, partial=True
    )
    if not serializer.is_valid():
        raise ActionFailed(_error_text(serializer.errors))
    serializer.save()
    ctx.issue.refresh_from_db()
    _queue_update(issue, data, current_instance, ctx)
    return {"work_item_id": str(issue.id), "changed": data}


def _ids_in(model, ids, **scope) -> set[str]:
    return {str(pk) for pk in model.objects.filter(pk__in=ids, **scope).values_list("pk", flat=True)}


def _check_states(config, project):
    from plane.db.models import State

    if "state_id" in config and not State.objects.filter(pk=config["state_id"], project=project).exists():
        raise ConfigError({"state_id": "Not a state of this project."})


def _check_labels(ids, project, key="label_ids"):
    from plane.db.models import Label

    missing = set(ids) - _ids_in(Label, ids, project=project)
    if missing:
        raise ConfigError({key: f"Not labels of this project: {', '.join(sorted(missing))}."})


def _check_members(ids, project, key="user_ids"):
    from plane.db.models import ProjectMember

    found = {
        str(pk)
        for pk in ProjectMember.objects.filter(
            project=project, member_id__in=ids, is_active=True, role__gte=15, member__is_active=True
        ).values_list("member_id", flat=True)
    }
    missing = set(ids) - found
    if missing:
        raise ConfigError({key: f"Not active members of this project: {', '.join(sorted(missing))}."})


def _is_project_member(user, project) -> bool:
    from plane.db.models import ProjectMember

    return ProjectMember.objects.filter(project=project, member=user, is_active=True, role__gte=15).exists()


def _state_for(config, issue):
    """The state a set_state action means on `issue`: the given one, or its project's default state of the group."""
    from plane.db.models import State

    if "state_id" in config:
        state = State.objects.filter(pk=config["state_id"], project_id=issue.project_id).first()
        if state is None:
            raise ActionFailed("The state is not in the work item's project.")
        return state
    states = State.objects.filter(project_id=issue.project_id, group=config["state_group"])
    state = states.filter(default=True).first() or states.order_by("sequence").first()
    if state is None:
        raise ActionFailed(f"The work item's project has no {config['state_group']} state.")
    return state


@register_action
class SetState(ActionType):
    key = "set_state"
    label = "Set state"
    description = "Move the work item to a state of the project, or (in any project) to the first state of a group."
    needs_work_item = True
    schema = {
        "type": "object",
        "properties": {"state_id": UUID, "state_group": {"type": "string", "enum": STATE_GROUPS}},
        "oneOf": [{"required": ["state_id"]}, {"required": ["state_group"]}],
        "additionalProperties": False,
    }

    def clean(self, config, scope):
        if "state_id" in config:
            if scope.is_workspace_rule:
                raise ConfigError({"state_id": "A workspace rule sets a state group, not one project's state."})
            _check_states(config, scope.project)
        return config

    def run(self, ctx, config):
        state = _state_for(config, ctx.issue)
        if ctx.issue.state_id == state.id:
            return {"work_item_id": str(ctx.issue.id), "unchanged": True, "state": state.name}
        detail = update_work_item(ctx, {"state": str(state.id)})
        return {**detail, "state": state.name}

    def plan(self, ctx, config):
        if ctx.issue is None:
            return f"Set the state ({config.get('state_group') or 'chosen state'}) on the work item created above."
        return f"Move {_key(ctx.issue)} to {_state_for(config, ctx.issue).name}."


@register_action
class SetPriority(ActionType):
    key = "set_priority"
    label = "Set priority"
    description = "Set the work item's priority."
    needs_work_item = True
    schema = {
        "type": "object",
        "properties": {"priority": {"type": "string", "enum": PRIORITIES}},
        "required": ["priority"],
        "additionalProperties": False,
    }

    def run(self, ctx, config):
        if ctx.issue.priority == config["priority"]:
            return {"work_item_id": str(ctx.issue.id), "unchanged": True}
        return update_work_item(ctx, {"priority": config["priority"]})

    def plan(self, ctx, config):
        return f"Set the priority of {_key(ctx.issue) if ctx.issue else 'the new work item'} to {config['priority']}."


class _Members(ActionType):
    """Add, remove or set a list of ids on the work item (assignees or labels)."""

    needs_work_item = True
    scopes = ("project",)
    field = ""
    ids_key = ""

    def current(self, issue) -> list[str]:
        raise NotImplementedError

    def check(self, ids, project):
        raise NotImplementedError

    def clean(self, config, scope):
        if config["mode"] != "set" and not config[self.ids_key]:
            raise ConfigError({self.ids_key: "Give at least one."})
        self.check(config[self.ids_key], scope.project)
        return config

    def target(self, issue, config) -> list[str]:
        have = self.current(issue)
        ids = [str(pk) for pk in config[self.ids_key]]
        if config["mode"] == "add":
            return have + [pk for pk in ids if pk not in have]
        if config["mode"] == "remove":
            return [pk for pk in have if pk not in ids]
        return ids

    def run(self, ctx, config):
        self.check(config[self.ids_key], ctx.issue.project)
        before = self.current(ctx.issue)
        after = self.target(ctx.issue, config)
        if set(before) == set(after):
            return {"work_item_id": str(ctx.issue.id), "unchanged": True}
        return update_work_item(ctx, {self.field: after})

    def plan(self, ctx, config):
        what = self.label.lower().replace("set ", "")
        if ctx.issue is None:
            return f"{config['mode'].capitalize()} {what} on the new work item."
        return (
            f"{config['mode'].capitalize()} {what} on {_key(ctx.issue)}: {len(self.target(ctx.issue, config))} after."
        )


@register_action
class SetAssignees(_Members):
    key = "set_assignees"
    label = "Set assignees"
    description = "Add, remove or replace the people assigned. They must be active members of the project."
    field = "assignees"
    ids_key = "user_ids"
    schema = {
        "type": "object",
        "properties": {"mode": MODES, "user_ids": _ids()},
        "required": ["mode", "user_ids"],
        "additionalProperties": False,
    }

    def current(self, issue):
        from plane.db.models import IssueAssignee

        return [str(pk) for pk in IssueAssignee.objects.filter(issue=issue).values_list("assignee_id", flat=True)]

    def check(self, ids, project):
        _check_members(ids, project, self.ids_key)


@register_action
class SetLabels(_Members):
    key = "set_labels"
    label = "Set labels"
    description = "Add, remove or replace labels. They must be labels of the project."
    field = "labels"
    ids_key = "label_ids"
    schema = {
        "type": "object",
        "properties": {"mode": MODES, "label_ids": _ids()},
        "required": ["mode", "label_ids"],
        "additionalProperties": False,
    }

    def current(self, issue):
        from plane.db.models import IssueLabel

        return [str(pk) for pk in IssueLabel.objects.filter(issue=issue).values_list("label_id", flat=True)]

    def check(self, ids, project):
        _check_labels(ids, project, self.ids_key)


@register_action
class SetDueDate(ActionType):
    key = "set_due_date"
    label = "Set due date"
    description = "Set the due date to a date, to N days from the run (in the workspace's time zone), or clear it."
    needs_work_item = True
    schema = {
        "type": "object",
        "properties": {
            "date": {"type": "string", "pattern": r"^\d{4}-\d{2}-\d{2}$"},
            "days_from_now": {"type": "integer", "minimum": 0, "maximum": 3650},
            "clear": {"const": True},
        },
        "oneOf": [{"required": ["date"]}, {"required": ["days_from_now"]}, {"required": ["clear"]}],
        "additionalProperties": False,
    }

    def clean(self, config, scope):
        if "date" in config:
            try:
                date.fromisoformat(config["date"])
            except ValueError:
                raise ConfigError({"date": "Not a valid date."})
        return config

    def due(self, ctx, config):
        from zoneinfo import ZoneInfo

        if config.get("clear"):
            return None
        if "date" in config:
            return config["date"]
        try:
            zone = ZoneInfo(getattr(ctx.workspace, "timezone", None) or "UTC")
        except Exception:
            zone = ZoneInfo("UTC")
        return (timezone.now().astimezone(zone).date() + timedelta(days=config["days_from_now"])).isoformat()

    def run(self, ctx, config):
        value = self.due(ctx, config)
        current = ctx.issue.target_date.isoformat() if ctx.issue.target_date else None
        if current == value:
            return {"work_item_id": str(ctx.issue.id), "unchanged": True}
        start = ctx.issue.start_date
        if value is not None and start is not None and start > date.fromisoformat(value):
            raise ActionFailed(f"The due date {value} would be before the start date {start.isoformat()}.")
        return update_work_item(ctx, {"target_date": value})

    def plan(self, ctx, config):
        value = self.due(ctx, config)
        return f"Set the due date to {value}." if value else "Clear the due date."


def post_comment(issue, body: str, bot, marker: dict, origin: str):
    """A comment on `issue` by the Automation `bot` (`body` is HTML, checked here), with its activity and webhook
    queued after commit; `marker` tells the rules it sets off where it came from."""
    from plane.api.serializers import IssueCommentCreateSerializer, IssueCommentSerializer
    from plane.bgtasks.issue_activities_task import issue_activity
    from plane.bgtasks.webhook_task import model_activity
    from plane.db.models import IssueComment
    from plane.utils.content_validator import validate_html_content

    is_valid, error, sanitized = validate_html_content(body)
    if not is_valid:
        raise ActionFailed(f"The comment is not valid: {error}")
    data = {"comment_html": sanitized or body, "access": "INTERNAL"}
    serializer = IssueCommentCreateSerializer(data=data)
    if not serializer.is_valid():
        raise ActionFailed(_error_text(serializer.errors))
    serializer.save(project_id=issue.project_id, issue_id=issue.id, actor=bot)
    comment = IssueComment.objects.get(pk=serializer.instance.id)
    created = IssueCommentSerializer(comment).data
    bot_id, slug = str(bot.id), issue.workspace.slug

    def queue():
        issue_activity.delay(
            type="comment.activity.created",
            requested_data=json.dumps(created, cls=DjangoJSONEncoder),
            actor_id=bot_id,
            issue_id=str(issue.id),
            project_id=str(issue.project_id),
            current_instance=None,
            epoch=int(timezone.now().timestamp()),
            notification=True,
            subscriber=False,
            origin=origin,
            automation=marker,
        )
        model_activity.delay(
            model_name="issue_comment",
            model_id=str(comment.id),
            requested_data=data,
            current_instance=None,
            actor_id=bot_id,
            slug=slug,
            origin=origin,
        )

    transaction.on_commit(queue)
    return comment


@register_action
class AddComment(ActionType):
    key = "add_comment"
    label = "Add comment"
    description = "Comment on the work item as the Automation bot. The text may use {{variables}}; it is plain text."
    needs_work_item = True
    schema = {
        "type": "object",
        "properties": {"text": {"type": "string", "minLength": 1, "maxLength": MAX_TEMPLATE}},
        "required": ["text"],
        "additionalProperties": False,
    }

    def run(self, ctx, config):
        issue = ctx.issue
        comment = post_comment(
            issue, to_html(render(config["text"], ctx.variables())), ctx.bot, ctx.marker(), ctx.origin
        )
        return {"work_item_id": str(issue.id), "comment_id": str(comment.id)}

    def plan(self, ctx, config):
        text = render(config["text"], ctx.variables())
        target = _key(ctx.issue) if ctx.issue else "the new work item"
        return f"Comment on {target}: {text[:200]}"


@register_action
class CreateWorkItem(ActionType):
    key = "create_work_item"
    label = "Create work item"
    description = (
        "Create a work item as the Automation bot, in the rule's project (a workspace rule names the project). When "
        "the run has no work item yet, the actions after this one act on the new one."
    )
    provides_work_item = True
    schema = {
        "type": "object",
        "properties": {
            "project_id": UUID,
            "name": {"type": "string", "minLength": 1, "maxLength": 255},
            "description": {"type": "string", "maxLength": MAX_TEMPLATE},
            "state_id": UUID,
            "priority": {"type": "string", "enum": PRIORITIES},
            "label_ids": {"type": "array", "items": UUID, "maxItems": MAX_IDS, "uniqueItems": True},
            "assignee_ids": {"type": "array", "items": UUID, "maxItems": MAX_IDS, "uniqueItems": True},
        },
        "required": ["name"],
        "additionalProperties": False,
    }

    def target_project(self, config, scope):
        from plane.db.models import Project

        if scope.is_workspace_rule:
            if "project_id" not in config:
                raise ConfigError({"project_id": "A workspace rule names the project to create the work item in."})
            project = Project.objects.filter(
                pk=config["project_id"], workspace=scope.workspace, archived_at__isnull=True
            ).first()
            if project is None:
                raise ConfigError({"project_id": "Not a project of this workspace."})
            # Workspace admins manage workspace rules, but only a project's members (as for project rules) may make
            # a rule write in that project.
            if not scope.runtime and scope.user is not None and not _is_project_member(scope.user, project):
                raise ConfigError({"project_id": "You can only choose a project you are a member of."})
            return project
        if "project_id" in config and str(config["project_id"]) != str(scope.project.id):
            raise ConfigError({"project_id": "A project rule creates work items in its own project."})
        return scope.project

    def clean(self, config, scope):
        project = self.target_project(config, scope)
        _check_states(config, project)
        if config.get("label_ids"):
            _check_labels(config["label_ids"], project)
        if config.get("assignee_ids"):
            _check_members(config["assignee_ids"], project, "assignee_ids")
        return config

    def run(self, ctx, config):
        from plane.api.serializers import IssueSerializer
        from plane.bgtasks.issue_activities_task import issue_activity
        from plane.bgtasks.webhook_task import model_activity

        project = self.target_project(config, _scope_of(ctx))
        variables = ctx.variables()
        data = {"name": render(config["name"], variables)[:255].strip() or ctx.rule.name[:255]}
        if config.get("description"):
            data["description_html"] = to_html(render(config["description"], variables))
        for key, target in (("state_id", "state"), ("priority", "priority")):
            if key in config:
                data[target] = config[key]
        if config.get("label_ids"):
            data["labels"] = config["label_ids"]
        if config.get("assignee_ids"):
            data["assignees"] = config["assignee_ids"]
        serializer = IssueSerializer(
            data=data,
            context={
                "project_id": project.id,
                "workspace_id": project.workspace_id,
                "default_assignee_id": project.default_assignee_id,
            },
        )
        try:
            serializer.is_valid(raise_exception=True)
        except drf_serializers.ValidationError as error:
            raise ActionFailed(_error_text(error))
        issue = serializer.save()
        bot_id, marker, origin, slug = str(ctx.bot.id), ctx.marker(), ctx.origin, project.workspace.slug
        requested = json.dumps(data, cls=DjangoJSONEncoder)

        def queue():
            issue_activity.delay(
                type="issue.activity.created",
                requested_data=requested,
                actor_id=bot_id,
                issue_id=str(issue.id),
                project_id=str(project.id),
                current_instance=None,
                epoch=int(timezone.now().timestamp()),
                notification=True,
                subscriber=False,
                origin=origin,
                automation=marker,
            )
            model_activity.delay(
                model_name="issue",
                model_id=str(issue.id),
                requested_data=data,
                current_instance=None,
                actor_id=bot_id,
                slug=slug,
                origin=origin,
            )

        transaction.on_commit(queue)
        issue.refresh_from_db()
        return {"work_item_id": str(issue.id), "key": f"{project.identifier}-{issue.sequence_id}", "name": issue.name}

    def plan(self, ctx, config):
        project = self.target_project(config, _scope_of(ctx))
        return f"Create a work item in {project.name}: {render(config['name'], ctx.variables())[:255]}"


def _scope_of(ctx):
    from plane.automation.engine import runtime_scope

    return runtime_scope(ctx.rule)
