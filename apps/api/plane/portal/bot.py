# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""The per-workspace "Customer portal" bot user that authors what contacts write in the portal.

The same pattern as the coding agent bot (`plane.coding.bot`): created on first use, not a workspace member, can't
sign in, gets no notifications, appears in no member list, on a reserved `.invalid` email domain. Which contact
wrote a comment is kept in `PortalComment` (`contact`, `author_name`), and the web app shows it as
"Portal: <name>".
"""

import uuid

from django.contrib.auth.hashers import make_password
from django.db import IntegrityError, transaction

from plane.db.models import User

BOT_TYPE = "customer_portal"
BOT_NAME = "Customer portal"
BOT_EMAIL_DOMAIN = "customer-portal.invalid"


class BotUnavailable(RuntimeError):
    """The bot's username is held by an account that is not the bot."""


def _find(username: str) -> User | None:
    user = User.objects.filter(username=username).first()
    if user is not None and not (user.is_bot and user.bot_type == BOT_TYPE):
        raise BotUnavailable(f"The username {username} belongs to an account that is not the customer portal bot.")
    return user


def portal_bot(workspace) -> User:
    username = f"customer_portal_{workspace.id.hex}"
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
