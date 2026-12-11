# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""The start_coding_job action: a coding job on the run's work item (`plane.coding.services.start_job`).

A coding job runs on its requester's own machines, so it is requested by the rule's owner (whoever created the rule),
not by the bot. The owner must still be an active member of the project when the rule runs; every limit the coding
app sets for people (one active job per action and work item, the active jobs per person) applies.
"""

from plane.automation.exceptions import ActionFailed
from plane.automation.registry import ActionType, ConfigError, register_action


def _choices():
    from plane.coding.models import CodingAction, CodingAgent

    return list(CodingAction.values), list(CodingAgent.values)


def _owner_can_run(owner, project) -> bool:
    from plane.db.models import ProjectMember

    return (
        owner is not None
        and owner.is_active
        and ProjectMember.objects.filter(project=project, member=owner, is_active=True, role__gte=15).exists()
    )


@register_action
class StartCodingJob(ActionType):
    key = "start_coding_job"
    label = "Start a coding job"
    description = (
        "Start a coding job (fix_bug, write_test or write_and_run_test) on the work item, requested by the rule's "
        "owner and run on their machines. The project must have coding jobs set up."
    )
    needs_work_item = True
    acts_as_owner = True
    scopes = ("project",)
    schema = {
        "type": "object",
        "properties": {
            "job_action": {"type": "string", "enum": ["fix_bug", "write_test", "write_and_run_test"]},
            "agent": {"type": "string", "enum": ["codex", "claude"]},
        },
        "required": ["job_action", "agent"],
        "additionalProperties": False,
    }

    def clean(self, config, scope):
        actions, agents = _choices()
        if config["job_action"] not in actions or config["agent"] not in agents:
            raise ConfigError("Unknown coding job action or agent.")
        if not scope.runtime and scope.user is not None and not _owner_can_run(scope.user, scope.project):
            raise ConfigError("Only a member of the project can add a coding job action: it runs as you.")
        return config

    def run(self, ctx, config):
        from plane.coding.exceptions import CodingError
        from plane.coding.services import start_job

        owner = ctx.rule.owner
        if not _owner_can_run(owner, ctx.issue.project):
            raise ActionFailed("The rule's owner can no longer start coding jobs in this project.")
        try:
            job = start_job(ctx.issue, config["job_action"], config["agent"], owner)
        except CodingError as error:
            raise ActionFailed(f"{error.message}{f' ({error.code})' if error.code else ''}")
        return {"work_item_id": str(ctx.issue.id), "job_id": str(job.id), "requested_by": str(owner.id)}

    def plan(self, ctx, config):
        from plane.coding.models import ProjectCodingSettings

        project = ctx.issue.project if ctx.issue is not None else ctx.rule.project
        settings = ProjectCodingSettings.objects.filter(project=project).first()
        if settings is None or not settings.is_configured:
            raise ActionFailed("Coding jobs are not set up for this project.")
        owner = ctx.rule.owner
        if not _owner_can_run(owner, project):
            raise ActionFailed("The rule's owner cannot start coding jobs in this project.")
        return f"Start a {config['job_action']} job with {config['agent']}, requested by {owner.display_name}."
