# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""The per-workspace "Automation" bot user that rule actions run as.

Made the same way as the coding agent bot (`plane.coding.bot`): created on first use, not a workspace member, cannot
sign in (bots are refused at sign-in), has a password nobody knows, gets no notifications and is in no member list.
Its email address is random and on a reserved domain (`.invalid` never resolves), so no one can register it first.
"""

import uuid

from django.contrib.auth.hashers import make_password
from django.db import IntegrityError, transaction

from plane.db.models import User

BOT_TYPE = "automation"
BOT_NAME = "Automation"
BOT_EMAIL_DOMAIN = "automation.invalid"


class BotUnavailable(RuntimeError):
    """The bot's username is held by an account that is not the bot."""


def bot_username(workspace_id) -> str:
    return f"automation_{uuid.UUID(str(workspace_id)).hex}"


def _find(username: str) -> User | None:
    user = User.objects.filter(username=username).first()
    if user is not None and not (user.is_bot and user.bot_type == BOT_TYPE):
        raise BotUnavailable(f"The username {username} belongs to an account that is not the automation bot.")
    return user


def is_automation_bot(user_id) -> bool:
    if not user_id:
        return False
    return User.objects.filter(pk=user_id, is_bot=True, bot_type=BOT_TYPE).exists()


def automation_bot(workspace) -> User:
    username = bot_username(workspace.id)
    bot = _find(username)
    if bot is not None:
        return bot
    try:
        with transaction.atomic():
            return User.objects.create(
                username=username,
                email=f"{uuid.uuid4().hex}@{BOT_EMAIL_DOMAIN}",
                display_name=BOT_NAME,
                first_name=BOT_NAME,
                last_name="",
                is_bot=True,
                bot_type=BOT_TYPE,
                password=make_password(uuid.uuid4().hex),
                is_password_autoset=True,
            )
    except IntegrityError:
        # Another worker created it first.
        bot = _find(username)
        if bot is None:
            raise
        return bot
