# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Every automation endpoint twice: `...APIEndpoint` for the public API (personal access tokens, for MCP and agents),
`...AppEndpoint` for the web app (session cookies). Each is written once as a mixin in `rule.py`."""

from plane.api.views.base import BaseAPIView as PublicBaseAPIView
from plane.app.views.base import BaseAPIView as AppBaseAPIView

from .rule import (
    AutomationRuleListMixin,
    AutomationRuleDetailMixin,
    AutomationRuleTestMixin,
    AutomationDraftTestMixin,
    AutomationRuleRunMixin,
    AutomationRunListMixin,
    AutomationRunDetailMixin,
    AutomationTypesMixin,
)


class AutomationRuleListAPIEndpoint(AutomationRuleListMixin, PublicBaseAPIView):
    pass


class AutomationRuleListAppEndpoint(AutomationRuleListMixin, AppBaseAPIView):
    pass


class AutomationRuleDetailAPIEndpoint(AutomationRuleDetailMixin, PublicBaseAPIView):
    pass


class AutomationRuleDetailAppEndpoint(AutomationRuleDetailMixin, AppBaseAPIView):
    pass


class AutomationRuleTestAPIEndpoint(AutomationRuleTestMixin, PublicBaseAPIView):
    pass


class AutomationRuleTestAppEndpoint(AutomationRuleTestMixin, AppBaseAPIView):
    pass


class AutomationDraftTestAPIEndpoint(AutomationDraftTestMixin, PublicBaseAPIView):
    pass


class AutomationDraftTestAppEndpoint(AutomationDraftTestMixin, AppBaseAPIView):
    pass


class AutomationRuleRunAPIEndpoint(AutomationRuleRunMixin, PublicBaseAPIView):
    pass


class AutomationRuleRunAppEndpoint(AutomationRuleRunMixin, AppBaseAPIView):
    pass


class AutomationRunListAPIEndpoint(AutomationRunListMixin, PublicBaseAPIView):
    pass


class AutomationRunListAppEndpoint(AutomationRunListMixin, AppBaseAPIView):
    pass


class AutomationRunDetailAPIEndpoint(AutomationRunDetailMixin, PublicBaseAPIView):
    pass


class AutomationRunDetailAppEndpoint(AutomationRunDetailMixin, AppBaseAPIView):
    pass


class AutomationTypesAPIEndpoint(AutomationTypesMixin, PublicBaseAPIView):
    pass


class AutomationTypesAppEndpoint(AutomationTypesMixin, AppBaseAPIView):
    pass
