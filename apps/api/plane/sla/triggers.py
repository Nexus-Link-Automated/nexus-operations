# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""The automation triggers for SLA timers: `sla_warning` and `sla_breached` (`plane.automation.registry`).

Their events carry the customer request, its customer and `sla` details (policy, metric, due time, time left), and
the request's primary work item when it has one, so work item actions (reassign, change priority, comment) act on it.
A request with no work item yet reaches workspace rules only, and actions that need a work item fail in that run.
The event carries the customer's and request's ids only; workspace rules get their names as template variables
(`plane.automation.templates`), project rules do not (customer data is for workspace admins).
"""

from plane.automation.registry import ConfigError, TriggerType, register_trigger
from plane.automation.triggers import UUID

SLA_WARNING = "sla.warning"
SLA_BREACHED = "sla.breached"

_SCHEMA = {
    "type": "object",
    "properties": {
        "metric": {"type": "string", "enum": ["first_response", "resolution"]},
        "policy_id": UUID,
    },
    "additionalProperties": False,
}


class _SLATrigger(TriggerType):
    schema = _SCHEMA

    def clean(self, config, scope):
        from plane.sla.models import SLAPolicy

        if (
            "policy_id" in config
            and not SLAPolicy.objects.filter(pk=config["policy_id"], workspace=scope.workspace).exists()
        ):
            raise ConfigError({"policy_id": "Not an SLA policy of this workspace."})
        return config

    def matches(self, config, event):
        sla = event.get("sla") or {}
        if "metric" in config and sla.get("metric") != config["metric"]:
            return False
        if "policy_id" in config and str(sla.get("policy_id")) != str(config["policy_id"]):
            return False
        return True


@register_trigger
class SLAWarning(_SLATrigger):
    key = "sla_warning"
    label = "SLA warning"
    description = (
        "A customer request's SLA clock passes its policy's warning threshold; optionally only one metric "
        "(first_response, resolution) or one policy. The work item is the request's primary one (none yet: "
        "workspace rules only). Customer and request names: workspace rules only."
    )
    events = (SLA_WARNING,)


@register_trigger
class SLABreached(_SLATrigger):
    key = "sla_breached"
    label = "SLA breached"
    description = (
        "A customer request's SLA clock passes its target; optionally only one metric (first_response, resolution) "
        "or one policy. The work item is the request's primary one (none yet: workspace rules only). Customer and "
        "request names: workspace rules only."
    )
    events = (SLA_BREACHED,)
