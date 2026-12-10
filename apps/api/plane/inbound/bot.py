# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""The per-workspace "Intake" bot user that creates intake items and comments from email and web forms.

Like the coding agent bot (`plane.coding.bot`) it is created on first use, is not a workspace member, cannot sign
in, gets no notifications and has a random address on a reserved domain that never resolves. The real sender is
stored on the intake item (`source_email`) and written at the top of the description or comment.
"""

import uuid

from django.contrib.auth.hashers import make_password
from django.db import IntegrityError, transaction

from plane.db.models import User

BOT_TYPE = "inbound_intake"
BOT_NAME = "Intake"
BOT_EMAIL_DOMAIN = "inbound-intake.invalid"


class BotUnavailable(RuntimeError):
    """The bot's username is held by an account that is not the bot."""


def _find(username: str) -> User | None:
    user = User.objects.filter(username=username).first()
    if user is not None and not (user.is_bot and user.bot_type == BOT_TYPE):
        raise BotUnavailable(f"The username {username} belongs to an account that is not the intake bot.")
    return user


def intake_bot(workspace) -> User:
    username = f"inbound_intake_{workspace.id.hex}"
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
        bot = _find(username)
        if bot is None:
            raise
        return bot
