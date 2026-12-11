# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Follow-up jobs: a coding job on the pull request an earlier job opened, because its CI failed or a reviewer asked
for changes (`plane.coding.linkback`).

A follow-up is started only when all of these hold, and otherwise the work item gets a comment saying why not:

- the project turned it on (`retry_on_ci_failure`, `follow_up_on_review`) and has coding jobs set up;
- the pull request has had fewer than `follow_up_limit` follow-ups (CI and review together; every follow-up job
  counts, whatever its outcome) and, for CI, fewer than `ci_retry_limit` CI follow-ups;
- no job of the pull request is still active;
- the person who started the original job may still run coding jobs in the project (an active member, not a guest,
  of the workspace and the project). The follow-up runs as that person, on their own machines (the one the earlier
  job asked for when it is still theirs and approved, else Auto): never as anyone else.

It uses the earlier job's action and agent and works on its branch: the machine checks the branch out, and the CRM
fast-forwards it with the new commit (`plane.coding.publish`), so the same pull request gets the fix.
"""

from dataclasses import dataclass

from plane.coding.exceptions import CodingError
from plane.coding.models import (
    CodingJob,
    CodingMachine,
    FollowUpReason,
    MachineState,
    ProjectCodingSettings,
)
from plane.coding.services import FollowUp, start_job
from plane.db.models import ProjectMember, WorkspaceMember

__all__ = ["Decision", "can_run_jobs", "pull_request_jobs", "start_follow_up"]

MEMBER_ROLE = 15
GITHUB_ACTOR = "GitHub link-back"


@dataclass
class Decision:
    job: CodingJob | None = None
    # Why no follow-up was started, said for the work item's comment; None when one was.
    why_not: str | None = None


def can_run_jobs(user, project) -> bool:
    if user is None or not user.is_active:
        return False
    return (
        WorkspaceMember.objects.filter(
            workspace_id=project.workspace_id, member=user, is_active=True, role__gte=MEMBER_ROLE
        ).exists()
        and ProjectMember.objects.filter(
            project_id=project.id, member=user, is_active=True, role__gte=MEMBER_ROLE
        ).exists()
    )


def pull_request_jobs(pr_url: str):
    """Every job of a pull request: the one that opened it and its follow-ups, oldest first."""
    jobs = CodingJob.objects.filter(pr_url=pr_url)
    if not jobs.exists():
        jobs = CodingJob.objects.filter(pr_url__iexact=pr_url)
    return list(jobs.select_related("issue", "issue__project", "project", "requested_by").order_by("created_at"))


_ERRORS = {
    "JOB_LIMIT": "the person who started the original job has too many coding jobs queued or running",
    "JOB_ACTIVE": "the work item already has an active job for this action",
    "WORK_ITEM_NOT_ELIGIBLE": "the work item is archived, a draft or waiting in intake",
    "CODING_NOT_CONFIGURED": "coding jobs are not set up for this project",
    # `start_job` checks the monthly usage caps (`plane.usage`) of the person the follow-up runs as.
    "USAGE_CAP_REACHED": "a monthly usage cap is reached for the person who started the original job (a workspace "
    "admin can change the caps in Workspace settings → Usage)",
}


def start_follow_up(jobs: list[CodingJob], reason: str, context: dict, coding_settings) -> Decision:
    """Start a follow-up on the pull request whose jobs are `jobs` (oldest first), or say why not."""
    parent = jobs[-1]
    project = parent.project
    if coding_settings is None or not coding_settings.is_configured:
        return Decision(why_not="Coding jobs are not set up for this project, so no follow-up job was started.")
    if reason == FollowUpReason.CI_FAILURE and not coding_settings.retry_on_ci_failure:
        return Decision(why_not="Automatic follow-up jobs for failed checks are off in this project's coding settings.")
    if reason == FollowUpReason.REVIEW and not coding_settings.follow_up_on_review:
        return Decision(why_not="Automatic follow-up jobs for reviews are off in this project's coding settings.")
    follow_ups = [job for job in jobs if job.is_follow_up]
    if len(follow_ups) >= coding_settings.follow_up_limit:
        return Decision(
            why_not=f"This pull request already had {len(follow_ups)} follow-up job(s), the project's limit; a person "
            "should take it from here."
        )
    if reason == FollowUpReason.CI_FAILURE:
        ci_runs = sum(1 for job in follow_ups if job.follow_up_reason == FollowUpReason.CI_FAILURE)
        if ci_runs >= coding_settings.ci_retry_limit:
            return Decision(
                why_not=f"This pull request's checks were already retried {ci_runs} time(s), the project's limit; a "
                "person should take it from here."
            )
    if any(job.is_active for job in jobs):
        return Decision(why_not="A job is still working on this pull request, so no other follow-up job was started.")
    requester = jobs[0].requested_by
    if not can_run_jobs(requester, project):
        return Decision(
            why_not="The person who started the original job can no longer run coding jobs in this project, so no "
            "follow-up job was started."
        )
    machine_id = None
    if parent.machine_id:
        machine_id = (
            CodingMachine.objects.filter(
                pk=parent.machine_id, workspace_id=parent.workspace_id, owner=requester, state=MachineState.ACTIVE
            )
            .values_list("pk", flat=True)
            .first()
        )
    try:
        job = start_job(
            parent.issue,
            parent.action,
            parent.agent,
            requester,
            machine_id=machine_id,
            follow_up=FollowUp(parent=parent, reason=reason, context=context, depth=len(follow_ups) + 1),
            audit_actor_name=GITHUB_ACTOR,
        )
    except CodingError as error:
        why = _ERRORS.get(error.code or "", error.message.rstrip("."))
        return Decision(why_not=f"No follow-up job was started: {why}.")
    return Decision(job=job)


def settings_for(project_id) -> ProjectCodingSettings | None:
    return ProjectCodingSettings.objects.filter(project_id=project_id).first()
