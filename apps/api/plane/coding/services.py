# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Starting, cancelling and retrying coding jobs. The views check who may; these enforce the job's own rules."""

from dataclasses import dataclass

from django.conf import settings
from django.db import IntegrityError, transaction

from plane.coding.audit import record
from plane.coding.exceptions import CodingError, Conflict, NotConfigured, TooMany
from plane.coding.machines import available_machine
from plane.coding.models import (
    ACTIVE_STATUSES,
    CodingJob,
    CodingMachine,
    JobOutcome,
    JobStatus,
    MachineState,
    ProjectCodingSettings,
)
from plane.coding.outcomes import apply_result, user_name
from plane.db.models import Issue, IssueSubscriber
from plane.usage.models import UsageKind
from plane.usage.services import check_caps, start_job_record


DEFAULT_MAX_ACTIVE_JOBS = 10


def max_active_jobs() -> int:
    """How many jobs one person (or bot) may have queued, running or waiting in a workspace at once."""
    try:
        return max(1, int(getattr(settings, "CODING_MAX_ACTIVE_JOBS_PER_USER", DEFAULT_MAX_ACTIVE_JOBS)))
    except (TypeError, ValueError):
        return DEFAULT_MAX_ACTIVE_JOBS


def require_configured(project) -> ProjectCodingSettings:
    coding_settings = ProjectCodingSettings.objects.filter(project=project).first()
    if coding_settings is None or not coding_settings.is_configured:
        raise NotConfigured(
            "Coding jobs are not set up for this project: a project admin must enable them and set the repository."
        )
    return coding_settings


def _active_conflict(issue, action) -> Conflict | None:
    active = CodingJob.objects.filter(issue=issue, action=action, status__in=ACTIVE_STATUSES).first()
    if active is None:
        return None
    return Conflict(
        "This work item already has an active job for this action.",
        code="JOB_ACTIVE",
        extra={"job_id": str(active.id)},
    )


@dataclass
class FollowUp:
    """What makes a job a follow-up (`plane.coding.follow_ups`): the job whose pull request it works on, why, what
    GitHub said, and how many follow-ups the pull request has had with it."""

    parent: CodingJob
    reason: str
    context: dict
    depth: int


def start_job(
    issue,
    action: str,
    agent: str,
    user,
    retry_of: CodingJob | None = None,
    machine_id=None,
    follow_up: FollowUp | None = None,
    audit_actor_name: str = "",
) -> CodingJob:
    """`machine_id` is one of the requester's approved machines, or None for Auto. A `follow_up` job works on its
    parent's pull request and branch. `audit_actor_name` names who started it when that was not `user` (the CRM, for
    a follow-up started from GitHub)."""
    require_configured(issue.project)
    # Not on drafts, archived work items or ones still waiting in intake: an outcome would move them.
    if not Issue.issue_objects.filter(pk=issue.pk).exists():
        raise CodingError(
            "Coding jobs can only run on active work items, not drafts, archived ones or ones waiting in intake.",
            code="WORK_ITEM_NOT_ELIGIBLE",
        )
    machine = available_machine(machine_id, issue.workspace, user) if machine_id else None
    conflict = _active_conflict(issue, action)
    if conflict:
        raise conflict
    limit = max_active_jobs()
    active = CodingJob.objects.filter(
        workspace_id=issue.workspace_id, requested_by=user, status__in=ACTIVE_STATUSES
    ).count()
    if active >= limit:
        raise TooMany(
            f"You have {active} coding jobs queued or running in this workspace; at most {limit} at a time. Wait for "
            "one to finish, or cancel one.",
            code="JOB_LIMIT",
        )
    try:
        with transaction.atomic():
            # Over a monthly cap: refused (USAGE_CAP_REACHED). The cap rows stay locked until this commits, with the
            # job's usage record made, so two starts at the cap cannot both pass.
            check_caps(issue.workspace, user, UsageKind.CODING_JOB, lock=True)
            extra = {}
            if follow_up is not None:
                extra = {
                    "follow_up_of": follow_up.parent,
                    "follow_up_reason": follow_up.reason,
                    "follow_up_context": follow_up.context,
                    "follow_up_depth": follow_up.depth,
                    # The pull request and branch it works on; publishing fast-forwards that branch.
                    "pr_url": follow_up.parent.pr_url,
                    "pr_branch": follow_up.parent.pr_branch,
                }
            job = CodingJob.objects.create(
                issue=issue,
                action=action,
                agent=agent,
                requested_by=user,
                retry_of=retry_of,
                machine=machine,
                **extra,
            )
            start_job_record(job, user)
            # So the outcome comment reaches the person who asked for the job.
            IssueSubscriber.objects.get_or_create(
                issue=issue,
                subscriber=user,
                defaults={"project_id": issue.project_id, "workspace_id": issue.workspace_id},
            )
            audit = {
                "project_id": issue.project_id,
                "work_item": str(issue.id),
                "job_action": action,
                "agent": agent,
                "machine": str(machine.id) if machine else "auto",
                "retry_of": str(retry_of.id) if retry_of else None,
            }
            if follow_up is not None:
                audit.update(
                    follow_up_of=str(follow_up.parent.id),
                    follow_up_reason=follow_up.reason,
                    pr_url=follow_up.parent.pr_url,
                    requested_by=str(user.id),
                )
            if audit_actor_name:
                audit["actor_name"] = audit_actor_name
            else:
                audit["actor"] = user
            name = "job.retried" if retry_of else ("job.follow_up_started" if follow_up else "job.started")
            record(issue.workspace_id, name, "job", job.id, **audit)
            return job
    except IntegrityError:
        # Another request started one between the check and the insert (coding_job_one_active_per_action), or
        # the machine was removed meanwhile (its foreign key fails at commit).
        if machine is not None and not CodingMachine.objects.filter(pk=machine.pk).exists():
            raise CodingError(
                "That machine is not one of your approved machines in this workspace.", code="MACHINE_NOT_AVAILABLE"
            )
        raise _active_conflict(issue, action) or Conflict("Could not start the job.", code="JOB_ACTIVE")


def _not_active() -> Conflict:
    return Conflict("Only a queued, running or waiting job can be cancelled.", code="JOB_NOT_ACTIVE")


def cancel_job(job: CodingJob, user) -> CodingJob:
    """End an active job as cancelled. Per the outcomes table this is a job error: the work item stays where it is
    and gets the "Job did not finish" comment with a retry hint."""
    if not job.is_active:
        raise _not_active()
    reason = f"Cancelled by {user_name(user)}."
    try:
        applied = apply_result(
            job, {"outcome": JobOutcome.JOB_ERROR.value, "reason": reason}, status=JobStatus.CANCELLED
        )
    except Conflict:
        applied = None
    # Unchanged or refused: it ended between the check above and the lock (another cancel, or a result).
    if applied is None or not applied.changed:
        raise _not_active()
    record(job.workspace_id, "job.cancelled", "job", job.id, actor=user, project_id=job.project_id)
    return applied.job


_SAME_MACHINE = object()


def retry_job(job: CodingJob, user, agent: str | None = None, machine_id=_SAME_MACHINE) -> CodingJob:
    """Leave `machine_id` out to keep the job's machine when it is still one the retrier may use (else Auto)."""
    if not job.is_retryable:
        raise Conflict(
            "Only a job that was cancelled or ended in a job error can be retried.", code="JOB_NOT_RETRYABLE"
        )
    if machine_id is _SAME_MACHINE:
        machine_id = None
        if job.machine_id is not None:
            machine_id = (
                CodingMachine.objects.filter(
                    pk=job.machine_id, workspace_id=job.workspace_id, owner=user, state=MachineState.ACTIVE
                )
                .values_list("pk", flat=True)
                .first()
            )
    follow_up = None
    if job.is_follow_up and job.follow_up_of_id:
        # A retried follow-up is a follow-up too: it works on the same pull request and branch.
        follow_up = FollowUp(
            parent=job.follow_up_of,
            reason=job.follow_up_reason,
            context=job.follow_up_context,
            depth=job.follow_up_depth,
        )
    return start_job(
        job.issue,
        job.action,
        agent or job.agent,
        user,
        retry_of=job,
        machine_id=machine_id,
        follow_up=follow_up,
    )
