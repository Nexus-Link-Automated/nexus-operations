# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

# `...Endpoint` is the web app's (session cookies), `...APIEndpoint` the public API's (personal access tokens): the same
# mixin under each (see `views.base`).

from .agent_dm import (  # noqa: F401
    AgentDmDetailEndpoint,
    AgentDmEndpoint,
    AgentDmPermissionDetailEndpoint,
    AgentDmPermissionEndpoint,
    AgentDmStopEndpoint,
)
from .agent import ChannelAgentDetailEndpoint, ChannelAgentEndpoint  # noqa: F401
from .attachment import AttachmentDetailEndpoint, AttachmentEndpoint  # noqa: F401
from .channel import (  # noqa: F401
    ChannelAccessEndpoint,
    ChannelAPIEndpoint,
    ChannelArchiveAPIEndpoint,
    ChannelArchiveEndpoint,
    ChannelDetailAPIEndpoint,
    ChannelDetailEndpoint,
    ChannelEndpoint,
    DirectMessageAPIEndpoint,
    DirectMessageEndpoint,
)
from .guest import GuestDmAccessEndpoint, GuestDmAccessListEndpoint  # noqa: F401
from .me import ChatMeAPIEndpoint, ChatMeEndpoint  # noqa: F401
from .search import MessageSearchAPIEndpoint, MessageSearchEndpoint  # noqa: F401
from .membership import (  # noqa: F401
    ChannelJoinAPIEndpoint,
    ChannelJoinEndpoint,
    ChannelLeaveAPIEndpoint,
    ChannelLeaveEndpoint,
    ChannelMemberAPIEndpoint,
    ChannelMemberDetailAPIEndpoint,
    ChannelMemberDetailEndpoint,
    ChannelMemberEndpoint,
    ChannelReadAPIEndpoint,
    ChannelReadEndpoint,
)
from .message import (  # noqa: F401
    MessageAPIEndpoint,
    MessageDetailAPIEndpoint,
    MessageDetailEndpoint,
    MessageEndpoint,
    MessageReplyAPIEndpoint,
    MessageReplyEndpoint,
    MessageWorkItemEndpoint,
)
