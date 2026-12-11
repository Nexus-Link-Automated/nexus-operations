# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""The trigger types. Each listens to event kinds from `plane.automation.events` and may narrow them with its config.

An event's `changes` are `[{"field", "old", "new", "old_id", "new_id"}]`, one per field the change touched (one per
label or assignee added or removed); a state change also has `new_group` and `old_group`.
"""

from plane.automation import cron
from plane.automation.events import (
    COMMENT_CREATED,
    CUSTOMER_REQUEST_CREATED,
    GITHUB_CHECKS_FAILED,
    GITHUB_ISSUE_OPENED,
    GITHUB_PR_MERGED,
    GITHUB_REVIEW_CHANGES_REQUESTED,
    WORK_ITEM_CREATED,
    WORK_ITEM_UPDATED,
)
from plane.automation.registry import ConfigError, TriggerType, register_trigger

UUID = {"type": "string", "format": "uuid", "pattern": "^[0-9a-fA-F-]{36}$"}
STATE_GROUPS = ["backlog", "unstarted", "started", "completed", "cancelled", "triage"]

# Fields `work_item_updated` can watch, as the activity log names them.
WATCHED_FIELDS = [
    "name",
    "description",
    "state",
    "priority",
    "assignees",
    "labels",
    "start_date",
    "target_date",
    "parent",
    "estimate_point",
]


def _same(value, expected) -> bool:
    if value is None:
        return False
    return str(value).strip().lower() == str(expected).strip().lower()


def _changes(event, field=None):
    return [change for change in event.get("changes") or [] if field is None or change.get("field") == field]


@register_trigger
class WorkItemCreated(TriggerType):
    key = "work_item_created"
    label = "Work item created"
    description = "A work item is created in the project (not a draft or an intake item)."
    events = (WORK_ITEM_CREATED,)


@register_trigger
class WorkItemUpdated(TriggerType):
    key = "work_item_updated"
    label = "Work item updated"
    description = (
        "A work item changes. Set `field` to watch one field, and `from` / `to` to require the old or new value "
        "(an id, or the value as the activity log shows it, case-insensitive)."
    )
    events = (WORK_ITEM_UPDATED,)
    schema = {
        "type": "object",
        "properties": {
            "field": {"type": "string", "enum": WATCHED_FIELDS},
            "from": {"type": "string", "maxLength": 255},
            "to": {"type": "string", "maxLength": 255},
        },
        "additionalProperties": False,
    }

    def clean(self, config, scope):
        if ("from" in config or "to" in config) and "field" not in config:
            raise ConfigError({"field": "Choose the field whose old or new value to match."})
        return config

    def matches(self, config, event):
        for change in _changes(event, config.get("field")):
            if "from" in config and not (
                _same(change.get("old_id"), config["from"]) or _same(change.get("old"), config["from"])
            ):
                continue
            if "to" in config and not (
                _same(change.get("new_id"), config["to"]) or _same(change.get("new"), config["to"])
            ):
                continue
            return True
        return False


@register_trigger
class StateChanged(TriggerType):
    key = "state_changed"
    label = "State changed"
    description = "A work item moves to another state; optionally only from or to a given state, or into a group."
    events = (WORK_ITEM_UPDATED,)
    schema = {
        "type": "object",
        "properties": {
            "from_state_id": UUID,
            "to_state_id": UUID,
            "to_state_group": {"type": "string", "enum": STATE_GROUPS},
        },
        "additionalProperties": False,
    }

    def clean(self, config, scope):
        if scope.is_workspace_rule and ("from_state_id" in config or "to_state_id" in config):
            raise ConfigError("A workspace rule can match state groups, not one project's states.")
        from plane.db.models import State

        for key in ("from_state_id", "to_state_id"):
            if key in config and not State.objects.filter(pk=config[key], project=scope.project).exists():
                raise ConfigError({key: "Not a state of this project."})
        return config

    def matches(self, config, event):
        for change in _changes(event, "state"):
            if "from_state_id" in config and not _same(change.get("old_id"), config["from_state_id"]):
                continue
            if "to_state_id" in config and not _same(change.get("new_id"), config["to_state_id"]):
                continue
            if "to_state_group" in config and change.get("new_group") != config["to_state_group"]:
                continue
            return True
        return False


@register_trigger
class LabelAdded(TriggerType):
    key = "label_added"
    label = "Label added"
    description = "A label is added to a work item; optionally only a given label."
    events = (WORK_ITEM_UPDATED,)
    scopes = ("project",)
    schema = {"type": "object", "properties": {"label_id": UUID}, "additionalProperties": False}

    def clean(self, config, scope):
        from plane.db.models import Label

        if "label_id" in config and not Label.objects.filter(pk=config["label_id"], project=scope.project).exists():
            raise ConfigError({"label_id": "Not a label of this project."})
        return config

    def matches(self, config, event):
        for change in _changes(event, "labels"):
            if not change.get("new_id"):
                continue
            if "label_id" in config and not _same(change["new_id"], config["label_id"]):
                continue
            return True
        return False


@register_trigger
class AssigneeChanged(TriggerType):
    key = "assignee_changed"
    label = "Assignee changed"
    description = "Someone is assigned to or unassigned from a work item; optionally only a given person or direction."
    events = (WORK_ITEM_UPDATED,)
    schema = {
        "type": "object",
        "properties": {"assignee_id": UUID, "change": {"type": "string", "enum": ["added", "removed", "any"]}},
        "additionalProperties": False,
    }

    def matches(self, config, event):
        direction = config.get("change", "any")
        for change in _changes(event, "assignees"):
            added = bool(change.get("new_id"))
            if direction == "added" and not added or direction == "removed" and added:
                continue
            person = change.get("new_id") if added else change.get("old_id")
            if "assignee_id" in config and not _same(person, config["assignee_id"]):
                continue
            return True
        return False


@register_trigger
class CommentAdded(TriggerType):
    key = "comment_added"
    label = "Comment added"
    description = "Someone comments on a work item; optionally only when the comment contains some text."
    events = (COMMENT_CREATED,)
    schema = {
        "type": "object",
        "properties": {"contains": {"type": "string", "minLength": 1, "maxLength": 255}},
        "additionalProperties": False,
    }

    def matches(self, config, event):
        if "contains" not in config:
            return True
        text = ((event.get("comment") or {}).get("text") or "").lower()
        return config["contains"].lower() in text


@register_trigger
class CustomerRequestCreated(TriggerType):
    key = "customer_request_created"
    label = "Customer request created"
    description = "A customer request is recorded in the workspace. Workspace rules only; there is no work item yet."
    events = (CUSTOMER_REQUEST_CREATED,)
    scopes = ("workspace",)
    provides_work_item = False


# GitHub link-back (`plane.coding.linkback`): events from the CRM's GitHub App on a project's linked repository.
# The CRM's own handling (moving the item, follow-up jobs) happens first; these let a rule add to it.


@register_trigger
class GitHubPullRequestMerged(TriggerType):
    key = "github_pr_merged"
    label = "GitHub: pull request merged"
    description = "A pull request a coding job opened for a work item was merged on GitHub."
    events = (GITHUB_PR_MERGED,)


@register_trigger
class GitHubChecksFailed(TriggerType):
    key = "github_checks_failed"
    label = "GitHub: checks failed"
    description = "CI checks failed on the latest commit of a pull request a coding job opened for a work item."
    events = (GITHUB_CHECKS_FAILED,)


@register_trigger
class GitHubReviewChangesRequested(TriggerType):
    key = "github_review_changes_requested"
    label = "GitHub: review requested changes"
    description = "A reviewer with write access asked for changes on a pull request a coding job opened."
    events = (GITHUB_REVIEW_CHANGES_REQUESTED,)


@register_trigger
class GitHubIssueOpened(TriggerType):
    key = "github_issue_opened"
    label = "GitHub: issue opened"
    description = (
        "An issue was opened in the project's linked GitHub repository and issue sync made it an intake item. There "
        "is no work item for the rule (intake items are not on the board yet)."
    )
    events = (GITHUB_ISSUE_OPENED,)
    scopes = ("project",)
    provides_work_item = False


@register_trigger
class Schedule(TriggerType):
    key = "schedule"
    label = "On a schedule"
    description = (
        "Runs at the times a five-field cron expression names, in the given IANA time zone (for example "
        "`0 9 * * 1-5` and `Europe/Berlin`: weekdays at 09:00 Berlin time). There is no work item; start with "
        "create_work_item to make one for the actions after it."
    )
    provides_work_item = False
    schema = {
        "type": "object",
        "properties": {
            "cron": {"type": "string", "minLength": 1, "maxLength": 120},
            "timezone": {"type": "string", "minLength": 1, "maxLength": 64},
        },
        "required": ["cron"],
        "additionalProperties": False,
    }

    def clean(self, config, scope):
        config.setdefault("timezone", "UTC")
        try:
            cron.parse(config["cron"])
        except cron.CronError as error:
            raise ConfigError({"cron": str(error)})
        try:
            cron.validate_timezone(config["timezone"])
        except cron.CronError as error:
            raise ConfigError({"timezone": str(error)})
        return config

    def matches(self, config, event):
        return False


@register_trigger
class Manual(TriggerType):
    key = "manual"
    label = "Run by hand"
    description = (
        "Runs only when a member runs it, on a work item they choose. The work item may be left out when no action "
        "needs one."
    )

    def matches(self, config, event):
        return False
