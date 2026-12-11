# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""The notify action: a message in a Messages channel, or a DM from the Automation bot to one person.

The message is an automatic one (`system_event = "automation"`, no sender), so nobody can edit it; it references the
run's work item, which shows as its card. As with the coding agent's questions (`plane.coding.questions`), a reader
who cannot see that work item reads only that an automation posted about a work item, never its text: not everyone
in a channel is in the project.

A DM goes in a direct channel between the person and the workspace's Automation bot, created on first use; the bot
is not a workspace member, so `Channel.objects.get_or_create_dm` (which requires two) is not used.
"""

import html

from django.db import IntegrityError, transaction

from plane.automation.exceptions import ActionFailed
from plane.automation.registry import ActionType, ConfigError, register_action
from plane.automation.templates import MAX_TEMPLATE, render, to_html
from plane.automation.triggers import UUID

GENERIC = "<p>An automation posted about a work item.</p>"
GENERIC_PROJECT = "<p>An automation posted about a project you are not a member of.</p>"


def _channel(channel_id, workspace):
    from plane.chat.models import Channel
    from plane.chat.models.channel import NAMED_KINDS

    return Channel.objects.filter(
        pk=channel_id, workspace=workspace, kind__in=NAMED_KINDS, archived_at__isnull=True
    ).first()


def _recipient(user_id, workspace):
    from plane.db.models import WorkspaceMember

    member = (
        WorkspaceMember.objects.filter(
            workspace=workspace, member_id=user_id, is_active=True, member__is_active=True, member__is_bot=False
        )
        .select_related("member")
        .first()
    )
    return member.member if member else None


def bot_dm(workspace, bot, user):
    """The direct channel between `user` and the Automation bot (made on first use)."""
    from plane.chat.events import EventType, channel_event, member_event, publish_on_commit
    from plane.chat.models import Channel, ChannelMember
    from plane.chat.models.channel import ChannelKind

    dm_key = ":".join(sorted([str(bot.id), str(user.id)]))
    channel = Channel.objects.filter(workspace=workspace, dm_key=dm_key).first()
    if channel is not None:
        if not ChannelMember.objects.filter(channel=channel, user=user).exists():
            ChannelMember.objects.create(channel=channel, user=user)
        return channel
    try:
        with transaction.atomic():
            channel = Channel.objects.create(workspace=workspace, kind=ChannelKind.DM, dm_key=dm_key)
            members = [ChannelMember.objects.create(channel=channel, user_id=uid) for uid in (bot.id, user.id)]
            publish_on_commit(
                *[member_event(EventType.MEMBER_ADDED, member) for member in members],
                channel_event(EventType.CHANNEL_CREATED, channel),
            )
        return channel
    except IntegrityError:
        return Channel.objects.get(workspace=workspace, dm_key=dm_key)


def body_for_reader(message, visible_keys, readable_projects=None) -> str:
    """An automation's message as one reader sees it: the text only for those who can see its work item, and, for a
    message kept to a project's members (an agent's answer), only for those members (`readable_projects`, from
    `projects_readable_in`; None counts as none)."""
    data = message.system_data if isinstance(message.system_data, dict) else {}
    text = data.get("html") if isinstance(data.get("html"), str) else None
    if text is None:
        return message.body_html
    if data.get("project") and data["project"] not in (readable_projects or ()):
        return message.body_html
    if not data.get("issue") or data["issue"] in visible_keys:
        return text
    return message.body_html


def projects_readable_in(messages, user) -> set[str]:
    """The projects, among those `messages` are kept to (`post_message(project_id=...)`), whose answers `user` may
    read: an active admin or member of the project (not a guest), in one query."""
    from plane.chat.models import MessageSystemEvent
    from plane.db.models import ProjectMember

    wanted = {
        message.system_data.get("project")
        for message in messages
        if message.system_event == MessageSystemEvent.AUTOMATION
        and isinstance(message.system_data, dict)
        and message.system_data.get("project")
    }
    if not wanted or user is None or not getattr(user, "is_authenticated", False):
        return set()
    return {
        str(project_id)
        for project_id in ProjectMember.objects.filter(
            project_id__in=wanted,
            member=user,
            is_active=True,
            role__gte=15,
            deleted_at__isnull=True,
            project__deleted_at__isnull=True,
        ).values_list("project_id", flat=True)
    }


def post_message(channel, rule, run_id, issue, text: str, signature: str = "", project_id=None):
    """An automatic message from `rule` in `channel`; `text` is safe HTML. With a work item, the text is shown only to
    readers who can see it (`body_for_reader`). With `project_id`, only to the project's admins and members as well:
    an agent's answer, worked out with its owner's rights in that project. `signature` names who wrote it (an agent),
    after the rule's name."""
    from plane.chat.events import EventType, message_event, publish_on_commit
    from plane.chat.models import Message, MessageReference, MessageSystemEvent

    by = f" · {html.escape(signature)}" if signature else ""
    rule_line = f"<p><em>Automation: {html.escape(rule.name)}{by}</em></p>"
    if issue is not None:
        shown_to_all = GENERIC
    elif project_id is not None:
        shown_to_all = GENERIC_PROJECT
    else:
        shown_to_all = text
    message = Message.objects.create(
        channel=channel,
        system_event=MessageSystemEvent.AUTOMATION,
        body_html=shown_to_all,
        system_data={
            "rule": str(rule.id),
            "rule_name": rule.name,
            "run": str(run_id) if run_id else None,
            "issue": str(issue.id) if issue is not None else None,
            "project": str(project_id) if project_id is not None else None,
            "html": text + rule_line,
        },
    )
    if issue is not None:
        MessageReference.objects.create(workspace_id=message.workspace_id, message=message, issue_id=issue.id)
    publish_on_commit(message_event(EventType.MESSAGE_CREATED, message))
    return message


@register_action
class Notify(ActionType):
    key = "notify"
    label = "Send a message"
    description = (
        "Post in a Messages channel (channel_id) or send a DM from the Automation bot (user_id). The text may use "
        "{{variables}}; it is plain text. Channel members who cannot see the work item see only that an automation "
        "posted about one."
    )
    schema = {
        "type": "object",
        "properties": {
            "channel_id": UUID,
            "user_id": UUID,
            "text": {"type": "string", "minLength": 1, "maxLength": MAX_TEMPLATE},
        },
        "required": ["text"],
        "oneOf": [{"required": ["channel_id"]}, {"required": ["user_id"]}],
        "additionalProperties": False,
    }

    def clean(self, config, scope):
        if "channel_id" in config:
            channel = _channel(config["channel_id"], scope.workspace)
            if channel is None:
                raise ConfigError({"channel_id": "Not an open channel of this workspace."})
            if not scope.runtime and scope.user is not None and channel.kind != "public":
                from plane.chat.models import ChannelMember

                if not ChannelMember.objects.filter(channel=channel, user=scope.user).exists():
                    raise ConfigError({"channel_id": "You can only choose a private channel you are in."})
        elif _recipient(config["user_id"], scope.workspace) is None:
            raise ConfigError({"user_id": "Not an active member of this workspace."})
        return config

    def run(self, ctx, config):
        if "channel_id" in config:
            channel = _channel(config["channel_id"], ctx.workspace)
            if channel is None:
                raise ActionFailed("The channel is archived or gone.")
            where = {"channel_id": str(channel.id)}
        else:
            user = _recipient(config["user_id"], ctx.workspace)
            if user is None:
                raise ActionFailed("The person is no longer an active member of the workspace.")
            channel = bot_dm(ctx.workspace, ctx.bot, user)
            where = {"channel_id": str(channel.id), "user_id": str(user.id)}
        text = to_html(render(config["text"], ctx.variables()))
        message = post_message(channel, ctx.rule, ctx.run.id if ctx.run else None, ctx.issue, text)
        return {**where, "message_id": str(message.id)}

    def plan(self, ctx, config):
        text = render(config["text"], ctx.variables())[:200]
        if "channel_id" in config:
            channel = _channel(config["channel_id"], ctx.workspace)
            return f"Post in #{channel.name if channel else '?'}: {text}"
        user = _recipient(config["user_id"], ctx.workspace)
        return f"Send a DM to {user.display_name if user else '?'}: {text}"
