# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""GitHub link-back: what the CRM does with a delivery from its GitHub App's webhook (`webhooks.py` takes it in).

Only pull requests a coding job opened count: one whose link is a job's `pr_url` (or, failing that, whose head is a
`nexus/...` branch a job pushed), in a repository a project's coding settings name. Everything is done by the
workspace's coding bot (comments, state changes, intake items) or as a follow-up job of the original requester
(`follow_ups.py`), never as a person.

- `pull_request` closed and merged: the work item moves to the project's done state (`done_state`, else its first
  state in the completed group) unless it is already completed; a comment links the pull request; active follow-up
  jobs on it end.
- `pull_request` closed, not merged: a comment.
- `check_suite` / `check_run` completed and failed: once every check on the pull request's head has finished, a
  follow-up job "fix CI failure" with the failed checks' output when the project allows one, else a comment.
- `pull_request_review` submitted, changes requested, by a reviewer with write access: a follow-up job with the
  review, else a comment.
- `issues` opened (issue sync on): an intake work item with the issue's title, its text as plain text, and a link.
- `issues` closed (issue sync on): a comment on the synced work item.

Completing a synced work item closes the GitHub issue (`close_synced_issues`, queued by `issue_sync.py`). Each of
the first four also sends an automation event (`github_pr_merged`, `github_checks_failed`,
`github_review_changes_requested`, `github_issue_opened`).

The same merge, check failure (per head commit) or review is acted on once, whichever deliveries bring it
(`GitHubHandledEvent`). Everything from GitHub is untrusted: escaped into comments, cut to size, and fenced as data
in a follow-up's instructions.
"""

import html
import logging
from dataclasses import dataclass, field
from datetime import UTC, timedelta

from django.conf import settings
from django.db import IntegrityError, transaction
from django.utils import timezone
from django.utils.dateparse import parse_datetime

from plane.coding import github
from plane.coding.audit import record
from plane.coding.bot import coding_bot
from plane.coding.exceptions import Conflict, InvalidResult
from plane.coding.follow_ups import pull_request_jobs, start_follow_up
from plane.coding.github import GitHubError, Repo
from plane.coding.models import (
    CodingJob,
    DeliveryStatus,
    FollowUpReason,
    GitHubDelivery,
    GitHubHandledEvent,
    GitHubIssueLink,
    JobOutcome,
    ProjectCodingSettings,
)
from plane.coding.outcomes import _link, _p, _text, apply_result, bot_update
from plane.db.models import Issue, State

logger = logging.getLogger("plane.coding")

__all__ = ["close_synced_issues", "done_state", "process_delivery"]

FAILED_CONCLUSIONS = {"failure", "timed_out", "startup_failure"}
# Reviewers whose reviews may start a follow-up job: people with write access to the repository.
TRUSTED_ASSOCIATIONS = {"OWNER", "MEMBER", "COLLABORATOR"}
CHECKS_MAX = 10
CHECK_TEXT_MAX = 4_000
ANNOTATIONS_MAX = 20
REVIEW_COMMENTS_MAX = 30
REVIEW_TEXT_MAX = 4_000
COMMENT_QUOTE_MAX = 1_500
ISSUE_TITLE_MAX = 255
ISSUE_BODY_MAX = 20_000
DEFAULT_MAX_EVENT_AGE_DAYS = 7
DEFAULT_ISSUE_SYNC_HOURLY_LIMIT = 30


@dataclass
class Result:
    status: str
    message: str
    project_id: object = None
    projects: list = field(default_factory=list)


def _ignored(message: str, project_id=None) -> Result:
    return Result(DeliveryStatus.IGNORED, message, project_id)


def _done(message: str, project_id=None) -> Result:
    return Result(DeliveryStatus.PROCESSED, message, project_id)


def _cut(value, limit: int) -> str:
    text = str(value or "").strip()
    return text if len(text) <= limit else text[:limit].rstrip() + " [cut]"


def _int(value) -> int | None:
    return value if isinstance(value, int) and not isinstance(value, bool) and value > 0 else None


def _login(user) -> str:
    login = (user or {}).get("login") if isinstance(user, dict) else None
    return _cut(login, 100) if isinstance(login, str) else ""


def _repo(payload: dict) -> Repo | None:
    repository = payload.get("repository") if isinstance(payload.get("repository"), dict) else {}
    full_name = repository.get("full_name")
    if not isinstance(full_name, str) or full_name.count("/") != 1:
        return None
    owner, name = full_name.split("/")
    return github.parse_repo(f"{github.web_url()}/{owner}/{name}")


def _same_repo(repo_url: str, repo: Repo) -> bool:
    parsed = github.parse_repo(repo_url or "")
    return parsed is not None and parsed.full_name.lower() == repo.full_name.lower()


def _first_time(key: str, delivery: GitHubDelivery) -> bool:
    """True once per key: the same merge, check failure or review is never acted on twice."""
    try:
        with transaction.atomic():
            GitHubHandledEvent.objects.create(key=key[:255], delivery_id=delivery.delivery_id)
        return True
    except IntegrityError:
        return False


def _setting_int(name: str, default: int) -> int:
    try:
        return max(1, int(getattr(settings, name, default)))
    except (TypeError, ValueError):
        return default


def _too_old(value) -> str | None:
    """Why an event is not acted on because of when it happened, or None.

    The signature covers the body only, and a body can be sent again under a new delivery id: what was handled is
    remembered (`GitHubHandledEvent`) for `GITHUB_WEBHOOK_HANDLED_RETENTION_DAYS`, and anything older than
    `GITHUB_WEBHOOK_MAX_EVENT_AGE_DAYS` (7; GitHub keeps deliveries for redelivery only a few days) is refused, so a
    captured delivery cannot be replayed once its record is gone."""
    try:
        when = parse_datetime(value) if isinstance(value, str) else None
    except ValueError:
        when = None
    if when is None:
        return "The delivery does not say when this happened, so it is not acted on."
    if timezone.is_naive(when):
        when = timezone.make_aware(when, UTC)
    days = _setting_int("GITHUB_WEBHOOK_MAX_EVENT_AGE_DAYS", DEFAULT_MAX_EVENT_AGE_DAYS)
    if when < timezone.now() - timedelta(days=days):
        return f"This happened more than {days} days ago (a replayed delivery?), so it is not acted on."
    return None


def done_state(project_id, coding_settings):
    """`(state, chosen)`: the state a merged pull request moves its work item to."""
    states = State.objects.filter(project_id=project_id)
    if coding_settings is not None and coding_settings.done_state_id:
        state = states.filter(pk=coding_settings.done_state_id).first()
        if state is not None:
            return state, True
    return states.filter(group="completed").order_by("sequence", "created_at").first(), False


def _settings(project_id) -> ProjectCodingSettings | None:
    return ProjectCodingSettings.objects.filter(project_id=project_id).first()


def _pr_jobs(repo: Repo, number: int | None) -> list[CodingJob]:
    """The jobs of pull request `number` of `repo` when a coding job opened it, oldest first; else empty.

    Matched on the repository and number only (the job's `pr_url`, which the CRM itself stored): never on the head
    branch's name, which anyone can give a branch of a fork."""
    jobs = pull_request_jobs(github.canonical_pr_url(repo, number)) if number else []
    return [job for job in jobs if _same_repo(_settings_repo(job.project_id), repo)]


def _pr_jobs_by_branch(repo: Repo, head_ref: str) -> list[CodingJob]:
    """For checks GitHub lists no pull request for: the jobs of the pull request whose job branch is `head_ref`.
    Only a candidate: `_checks` then confirms with GitHub that the pull request's head is this repository's branch at
    the checked commit."""
    if not head_ref.startswith("nexus/"):
        return []
    first = (
        CodingJob.objects.filter(
            pr_branch=head_ref,
            follow_up_reason="",
            pr_url__istartswith=f"{github.web_url()}/{repo.owner}/{repo.name}/pull/",
        )
        .order_by("created_at")
        .first()
    )
    return _pr_jobs(repo, _pr_number(first.pr_url)) if first else []


def _head_repo(pull: dict) -> str | None:
    """The pull request's head repository (`owner/name`, lowercased) as the delivery names it; None when absent."""
    head = pull.get("head") if isinstance(pull.get("head"), dict) else {}
    head_repo = head.get("repo")
    if not isinstance(head_repo, dict):
        return None
    name = head_repo.get("full_name")
    return name.lower() if isinstance(name, str) else None


def _pr_number(pr_url: str) -> int | None:
    tail = (pr_url or "").rstrip("/").rsplit("/", 1)[-1]
    return int(tail) if tail.isdigit() else None


def _settings_repo(project_id) -> str:
    return ProjectCodingSettings.objects.filter(project_id=project_id).values_list("repo_url", flat=True).first() or ""


def _active_issue(issue: Issue) -> bool:
    return Issue.issue_objects.filter(pk=issue.pk).exists()


def _pr_link(url: str, number) -> str:
    return f"pull request #{int(number)} ({_link(url)})" if url else f"pull request #{int(number)}"


def _github_event(kind, delivery, job_or_issue, github_data: dict):
    from plane.automation.events import queue_github_event

    issue = job_or_issue if isinstance(job_or_issue, Issue) else job_or_issue.issue
    queue_github_event(
        kind,
        f"github:{delivery.delivery_id}:{issue.project_id}",
        issue.workspace_id,
        issue.project_id,
        issue.id if Issue.issue_objects.filter(pk=issue.pk).exists() else None,
        coding_bot(issue.workspace).id,
        github_data,
    )


# --------------------------------------------------------------------------- pull_request


def _end_follow_ups(jobs, reason: str) -> None:
    for job in jobs:
        if job.is_active and job.is_follow_up:
            try:
                apply_result(job, {"outcome": JobOutcome.JOB_ERROR.value, "reason": reason}, actor_name="GitHub")
            except (Conflict, InvalidResult):
                pass


def _pull_request(delivery: GitHubDelivery, payload: dict) -> Result:
    if payload.get("action") != "closed":
        return _ignored(f"The CRM does not act on pull_request {payload.get('action') or ''}.".replace(" .", "."))
    repo = _repo(payload)
    pull = payload.get("pull_request") if isinstance(payload.get("pull_request"), dict) else {}
    number = _int(pull.get("number")) or _int(payload.get("number"))
    if repo is None or number is None:
        return _ignored("The delivery names no repository or pull request.")
    jobs = _pr_jobs(repo, number)
    if not jobs or _head_repo(pull) not in (None, repo.full_name.lower()):
        return _ignored("Not a pull request a coding job opened.")
    stale = _too_old(pull.get("closed_at"))
    if stale:
        return _ignored(stale, jobs[-1].project_id)
    merged = bool(pull.get("merged"))
    key = (
        f"merged:{repo.full_name.lower()}:{number}"
        if merged
        else (f"closed:{repo.full_name.lower()}:{number}:{pull.get('closed_at') or delivery.delivery_id}")
    )
    if not _first_time(key, delivery):
        return _ignored("Already handled.", jobs[-1].project_id)
    latest = jobs[-1]
    issue = latest.issue
    url = latest.pr_url
    by = _login(pull.get("merged_by") if merged else payload.get("sender"))
    _end_follow_ups(jobs, f"The pull request was {'merged' if merged else 'closed'} on GitHub while this job ran.")
    if not _active_issue(issue):
        return _ignored("The work item is archived, deleted or in intake; nothing was changed.", issue.project_id)
    who = f" by {html.escape(by)}" if by else ""
    if not merged:
        bot_update(
            issue,
            comment_html=_p(
                f"The {_pr_link(url, number)} was closed without merging{who}. The work item stays where it is."
            ),
        )
        return _done("A pull request was closed without merging: commented.", issue.project_id)

    coding_settings = _settings(issue.project_id)
    state, _ = done_state(issue.project_id, coding_settings)
    current = State.all_state_objects.filter(pk=issue.state_id).values_list("group", flat=True).first()
    if state is None:
        where = (
            "This project has no completed state, so the work item was not moved. A project admin can choose one in "
            "the project's coding settings."
        )
        target = None
    elif current == "completed":
        where, target = "The work item is already completed, so it was not moved.", None
    else:
        where, target = f"Moved to {html.escape(state.name)}.", state
    _, moved = bot_update(issue, state=target, comment_html=_p(f"The {_pr_link(url, number)} was merged{who}. {where}"))
    record(
        issue.workspace_id,
        "job.pull_request_merged",
        "job",
        latest.id,
        actor_name="GitHub",
        project_id=issue.project_id,
        pr_url=url,
        moved_to=str(target.id) if moved else None,
    )
    _github_event(
        "github.pr_merged",
        delivery,
        latest,
        {
            "repo": repo.full_name,
            "number": number,
            "url": url,
            "title": _cut(pull.get("title"), 300),
            "actor": by,
        },
    )
    return _done(
        "A pull request was merged: the work item was moved." if moved else "A pull request was merged: commented.",
        issue.project_id,
    )


# --------------------------------------------------------------------------- check_suite / check_run


def _check_from_payload(run: dict) -> dict:
    output = run.get("output") if isinstance(run.get("output"), dict) else {}
    return {
        "name": _cut(run.get("name"), 200),
        "conclusion": str(run.get("conclusion") or ""),
        "title": _cut(output.get("title"), 500),
        "summary": _cut(output.get("summary"), CHECK_TEXT_MAX),
        "text": _cut(output.get("text"), CHECK_TEXT_MAX),
        "url": str(run.get("html_url") or "")[:500],
        "annotations": [],
    }


def _annotations(repo: Repo, run: dict, token) -> list[dict]:
    output = run.get("output") if isinstance(run.get("output"), dict) else {}
    run_id = _int(run.get("id"))
    if not run_id or not output.get("annotations_count"):
        return []
    try:
        notes = github.check_run_annotations(repo, run_id, token, limit=ANNOTATIONS_MAX)
    except GitHubError:
        return []
    return [
        {
            "path": _cut(note.get("path"), 300),
            "line": _int(note.get("start_line")),
            "level": _cut(note.get("annotation_level"), 20),
            "message": _cut(note.get("message"), 1000),
        }
        for note in notes
    ]


def _checks(delivery: GitHubDelivery, payload: dict) -> Result:
    if payload.get("action") != "completed":
        return _ignored(f"The CRM does not act on {delivery.event} {payload.get('action') or ''}.".strip())
    kind = delivery.event
    item = payload.get(kind) if isinstance(payload.get(kind), dict) else {}
    conclusion = str(item.get("conclusion") or "")
    if conclusion not in FAILED_CONCLUSIONS:
        return _ignored(f"Checks ended with {conclusion or 'no conclusion'}: nothing to do.")
    repo = _repo(payload)
    head_sha = str(item.get("head_sha") or "")
    if repo is None or len(head_sha) != 40:
        return _ignored("The delivery names no repository or commit.")
    stale = _too_old(item.get("completed_at") if kind == "check_run" else item.get("updated_at"))
    if stale:
        return _ignored(stale)
    suite = item if kind == "check_suite" else (item.get("check_suite") or {})
    head_ref = str(suite.get("head_branch") or "")
    listed = [pr for pr in item.get("pull_requests") or [] if isinstance(pr, dict)]
    jobs = []
    for pr in listed:
        jobs = _pr_jobs(repo, _int(pr.get("number")))
        if jobs:
            break
    if not jobs and not listed:
        # GitHub lists no pull request for checks that started before it was opened (or for a fork's branch, which
        # may carry the same name): a candidate by its job branch, confirmed against GitHub just below.
        jobs = _pr_jobs_by_branch(repo, head_ref)
    if not jobs:
        return _ignored("Not a pull request a coding job opened.")
    latest = jobs[-1]
    project_id = latest.project_id
    if any(job.outcome == JobOutcome.BUG_FOUND for job in jobs):
        return _ignored(
            "The pull request carries a failing test on purpose: its checks are expected to fail.", project_id
        )
    number = _pr_number(latest.pr_url)

    note = ""
    failed = []
    token = None
    try:
        token = github.repo_token(repo, github.CHECKS_PERMISSIONS)
    except GitHubError as error:
        # Without the checks permission: only what the delivery itself says, once the pull request is confirmed.
        note = f"The CRM could not read the checks' details from GitHub: {_cut(error.message, 300)}"
    try:
        pull = github.pull_request(repo, number, token or github.repo_token(repo, github.REVIEW_PERMISSIONS))
    except GitHubError as error:
        # Never acted on unconfirmed: the checks may be a fork's, or of a commit the pull request no longer has.
        return Result(
            DeliveryStatus.FAILED,
            f"GitHub could not confirm the pull request's head: {_cut(error.message, 300)} Redeliver it from GitHub.",
            project_id,
        )
    if pull.get("state") != "open":
        return _ignored("The pull request is no longer open.", project_id)
    if pull.get("head_repo") != repo.full_name.lower():
        return _ignored("The pull request's head is not a branch of the repository.", project_id)
    if pull.get("head_sha") != head_sha:
        return _ignored("The checks were for an older commit of the pull request.", project_id)
    if token is not None:
        try:
            runs = github.check_runs(repo, head_sha, token)
            if any(run.get("status") != "completed" for run in runs):
                return _ignored("Other checks are still running; the CRM acts when the last one ends.", project_id)
            for run in [run for run in runs if run.get("conclusion") in FAILED_CONCLUSIONS][:CHECKS_MAX]:
                check = _check_from_payload(run)
                check["annotations"] = _annotations(repo, run, token)
                failed.append(check)
        except GitHubError as error:
            note = f"The CRM could not read the checks' details from GitHub: {_cut(error.message, 300)}"
            token = None
    if token is None:
        if kind == "check_run":
            failed = [_check_from_payload(item)]
        else:
            app = _cut(((item.get("app") or {}).get("name")), 100) or "a CI app"
            failed = [{"name": f"Check suite from {app}", "conclusion": conclusion, "annotations": []}]
    if not failed:
        return _ignored("No check failed on the pull request's latest commit.", project_id)
    if not _first_time(f"checks:{repo.full_name.lower()}:{head_sha}", delivery):
        return _ignored("Already handled.", project_id)

    context = {"head_sha": head_sha, "checks": failed}
    if note:
        context["note"] = note
    names = [check["name"] for check in failed]
    result = _follow_up_or_comment(
        jobs,
        FollowUpReason.CI_FAILURE,
        context,
        lead=(
            f"Checks failed on the {_pr_link(latest.pr_url, number)}: "
            + ", ".join(f"<code>{html.escape(name)}</code>" for name in names)
            + "."
        ),
    )
    _github_event(
        "github.checks_failed",
        delivery,
        latest,
        {"repo": repo.full_name, "number": number, "url": latest.pr_url, "checks": names, "actor": ""},
    )
    return result


def _follow_up_or_comment(jobs, reason, context, lead: str, quote: str = "") -> Result:
    latest = jobs[-1]
    issue = latest.issue
    if not _active_issue(issue):
        return _ignored("The work item is archived, deleted or in intake; nothing was done.", issue.project_id)
    decision = start_follow_up(jobs, reason, context, _settings(issue.project_id))
    parts = [_p(lead)]
    if quote:
        parts.append(f"<blockquote>{_p(_text(_cut(quote, COMMENT_QUOTE_MAX)))}</blockquote>")
    if decision.job is not None:
        requester = html.escape(_who(decision.job.requested_by))
        parts.append(
            _p(
                f"A follow-up coding job ({html.escape(decision.job.get_follow_up_reason_display().lower())}) was "
                f"started for {requester}, on their machines; its changes go on the same pull request."
            )
        )
        message = "A follow-up job was started."
    else:
        parts.append(_p(html.escape(decision.why_not or "")))
        message = "Commented; no follow-up job was started."
    bot_update(issue, comment_html="".join(parts))
    return _done(message, issue.project_id)


def _who(user) -> str:
    from plane.coding.outcomes import user_name

    return user_name(user)


# --------------------------------------------------------------------------- pull_request_review


def _review(delivery: GitHubDelivery, payload: dict) -> Result:
    review = payload.get("review") if isinstance(payload.get("review"), dict) else {}
    if payload.get("action") != "submitted" or str(review.get("state") or "").lower() != "changes_requested":
        return _ignored("Only reviews that request changes are acted on.")
    repo = _repo(payload)
    pull = payload.get("pull_request") if isinstance(payload.get("pull_request"), dict) else {}
    number = _int(pull.get("number"))
    review_id = _int(review.get("id"))
    if repo is None or number is None or review_id is None:
        return _ignored("The delivery names no repository, pull request or review.")
    jobs = _pr_jobs(repo, number)
    if not jobs or _head_repo(pull) not in (None, repo.full_name.lower()):
        return _ignored("Not a pull request a coding job opened.")
    project_id = jobs[-1].project_id
    stale = _too_old(review.get("submitted_at"))
    if stale:
        return _ignored(stale, project_id)
    if str(review.get("author_association") or "") not in TRUSTED_ASSOCIATIONS:
        # On a public repository anyone may review: only people with write access steer a coding job.
        return _ignored("The reviewer has no write access to the repository.", project_id)
    if pull.get("state") not in (None, "open"):
        return _ignored("The pull request is no longer open.", project_id)
    reviewer = _login(review.get("user"))
    try:
        token = github.repo_token(repo, github.REVIEW_PERMISSIONS)
        # The association alone is not write access: an organisation member or an invited collaborator may only
        # read or triage. GitHub says what the reviewer may do.
        allowed = github.has_write_access(repo, reviewer, token)
    except GitHubError as error:
        return Result(
            DeliveryStatus.FAILED,
            f"GitHub could not confirm the reviewer's access: {_cut(error.message, 300)} Redeliver it from GitHub.",
            project_id,
        )
    if not allowed:
        return _ignored("The reviewer has no write access to the repository.", project_id)
    if not _first_time(f"review:{repo.full_name.lower()}:{review_id}", delivery):
        return _ignored("Already handled.", project_id)

    comments = []
    context = {
        "review_id": review_id,
        "reviewer": reviewer,
        "url": str(review.get("html_url") or "")[:500],
        "body": _cut(review.get("body"), REVIEW_TEXT_MAX),
        "comments": comments,
    }
    try:
        for comment in github.review_comments(repo, number, review_id, token, limit=REVIEW_COMMENTS_MAX):
            # Only the reviewer's own line comments, in case the page holds others.
            if reviewer and _login(comment.get("user")).lower() != reviewer.lower():
                continue
            comments.append(
                {
                    "path": _cut(comment.get("path"), 300),
                    "line": _int(comment.get("line")) or _int(comment.get("original_line")),
                    "body": _cut(comment.get("body"), REVIEW_TEXT_MAX),
                }
            )
    except GitHubError as error:
        context["note"] = f"The CRM could not read the review's line comments: {_cut(error.message, 300)}"
    latest = jobs[-1]
    who = f" by {html.escape(reviewer)}" if reviewer else ""
    result = _follow_up_or_comment(
        jobs,
        FollowUpReason.REVIEW,
        context,
        lead=f"Changes were requested{who} on the {_pr_link(latest.pr_url, number)}"
        + (f", with {len(comments)} line comment(s)." if comments else "."),
        quote=context["body"],
    )
    _github_event(
        "github.review_changes_requested",
        delivery,
        latest,
        {
            "repo": repo.full_name,
            "number": number,
            "url": latest.pr_url,
            "title": _cut(pull.get("title"), 300),
            "actor": reviewer,
            "review": _cut(review.get("body"), 500),
        },
    )
    return result


# --------------------------------------------------------------------------- issues


def _sync_projects(repo: Repo):
    """The projects with issue sync on whose repository is `repo`."""
    candidates = ProjectCodingSettings.objects.filter(
        issue_sync=True,
        repo_url__icontains=f"/{repo.owner}/{repo.name}",
        project__archived_at__isnull=True,
        project__deleted_at__isnull=True,
    ).select_related("project", "project__workspace")
    return [settings for settings in candidates if _same_repo(settings.repo_url, repo)]


def _sync_error(coding_settings: ProjectCodingSettings, message: str) -> None:
    ProjectCodingSettings.objects.filter(pk=coding_settings.pk).update(
        issue_sync_error=message[:500], issue_sync_error_at=timezone.now()
    )


def _sync_ok(project_id) -> None:
    ProjectCodingSettings.objects.filter(project_id=project_id).exclude(issue_sync_error="").update(
        issue_sync_error="", issue_sync_error_at=None
    )


def _issue_description(url: str, author: str, body: str) -> str:
    """The GitHub issue's text as plain-text paragraphs: its Markdown and HTML are never rendered."""
    from plane.automation.templates import to_html

    lead = _p(
        "Opened on GitHub",
        f" by {html.escape(author)}" if author else "",
        ": ",
        _link(url),
    )
    return lead + (to_html(_cut(body, ISSUE_BODY_MAX)) if body.strip() else "")


def _create_intake_item(coding_settings, repo: Repo, issue_data: dict) -> Issue | None:
    import json

    from crum import impersonate
    from django.core.serializers.json import DjangoJSONEncoder

    from plane.api.views.intake import ensure_default_intake
    from plane.bgtasks.issue_activities_task import issue_activity
    from plane.db.models import IntakeIssue, IssueLink, StateGroup
    from plane.db.models.intake import SourceType
    from plane.utils.content_validator import validate_html_content

    project = coding_settings.project
    number = issue_data["number"]
    url = issue_data["url"]
    if not project.intake_view:
        _sync_error(coding_settings, f"Issue #{number} was not synced: Intake is off in this project.")
        return None
    if GitHubIssueLink.objects.filter(project=project, repo=repo.full_name.lower(), number=number).exists():
        return None
    limit = _setting_int("GITHUB_ISSUE_SYNC_HOURLY_LIMIT", DEFAULT_ISSUE_SYNC_HOURLY_LIMIT)
    if (
        GitHubIssueLink.objects.filter(project=project, created_at__gte=timezone.now() - timedelta(hours=1)).count()
        >= limit
    ):
        # Anyone can open issues on a public repository: a flood must not bury the project's intake (nor set off
        # its automation rules once per issue).
        _sync_error(
            coding_settings,
            f"Issue #{number} was not synced: {limit} GitHub issues were synced in the last hour, the limit.",
        )
        return None
    bot = coding_bot(project.workspace)
    with transaction.atomic(), impersonate(bot):
        if GitHubIssueLink.objects.filter(project=project, repo=repo.full_name.lower(), number=number).exists():
            return None
        intake = ensure_default_intake(project)
        triage = State.triage_objects.filter(project=project).first()
        if triage is None:
            triage = State.objects.create(
                name="Triage",
                group=StateGroup.TRIAGE.value,
                project=project,
                workspace_id=project.workspace_id,
                color="#4E5355",
                sequence=65000,
                default=False,
            )
        _, _, description = validate_html_content(_issue_description(url, issue_data["author"], issue_data["body"]))
        issue = Issue.objects.create(
            name=issue_data["title"] or f"GitHub issue #{number}",
            description_html=description or "<p></p>",
            priority="none",
            project=project,
            state=triage,
        )
        intake_issue = IntakeIssue.objects.create(
            intake=intake,
            project=project,
            issue=issue,
            source=SourceType.IN_APP,
            external_source="github",
            external_id=f"{repo.full_name.lower()}#{number}"[:255],
        )
        IssueLink.objects.create(issue=issue, project=project, url=url, title=f"GitHub issue #{number}")
        GitHubIssueLink.objects.create(
            project=project, issue=issue, repo=repo.full_name.lower(), number=number, url=url
        )
        requested = {"name": issue.name, "source": "github", "url": url}
        transaction.on_commit(
            lambda: issue_activity.delay(
                type="issue.activity.created",
                requested_data=json.dumps(requested, cls=DjangoJSONEncoder),
                actor_id=str(bot.id),
                issue_id=str(issue.id),
                project_id=str(project.id),
                current_instance=None,
                epoch=int(timezone.now().timestamp()),
                intake=str(intake_issue.id),
            )
        )
    return issue


def _issues(delivery: GitHubDelivery, payload: dict) -> Result:
    action = payload.get("action")
    if action not in ("opened", "closed"):
        return _ignored(f"The CRM does not act on issues {action or ''}.".replace(" .", "."))
    repo = _repo(payload)
    item = payload.get("issue") if isinstance(payload.get("issue"), dict) else {}
    number = _int(item.get("number"))
    url = str(item.get("html_url") or "")
    if repo is None or number is None:
        return _ignored("The delivery names no repository or issue.")
    expected = f"{github.web_url()}/{repo.owner}/{repo.name}/issues/{number}"
    if url.lower() != expected.lower():
        url = expected
    if item.get("pull_request"):
        return _ignored("A pull request, not an issue.")
    projects = _sync_projects(repo)
    if not projects:
        return _ignored("No project syncs this repository's issues.")
    stale = _too_old(item.get("created_at") if action == "opened" else item.get("closed_at"))
    if stale:
        return _ignored(stale)

    if action == "opened":
        data = {
            "number": number,
            "url": url,
            "title": " ".join(_cut(item.get("title"), ISSUE_TITLE_MAX - 10).split())[:ISSUE_TITLE_MAX],
            "body": str(item.get("body") or ""),
            "author": _login(item.get("user")),
        }
        created = 0
        last_project = None
        for coding_settings in projects:
            issue = _create_intake_item(coding_settings, repo, data)
            if issue is None:
                continue
            created += 1
            last_project = coding_settings.project_id
            _sync_ok(coding_settings.project_id)
            _github_event(
                "github.issue_opened",
                delivery,
                issue,
                {"repo": repo.full_name, "number": number, "url": url, "title": data["title"], "actor": data["author"]},
            )
        if not created:
            return _ignored("The issue was already synced, or Intake is off.", projects[0].project_id)
        return _done(f"An issue was synced into intake ({created} project(s)).", last_project)

    # closed
    if not _first_time(f"issue_closed:{repo.full_name.lower()}:{number}:{item.get('closed_at') or ''}", delivery):
        return _ignored("Already handled.")
    sender = _login(payload.get("sender"))
    if sender and sender.lower() == github.app_bot_login():
        return _ignored("The CRM closed this issue itself.")
    reason = "as not planned" if item.get("state_reason") == "not_planned" else "as completed"
    project_ids = {s.project_id for s in projects}
    links = GitHubIssueLink.objects.filter(
        repo=repo.full_name.lower(), number=number, project_id__in=project_ids
    ).select_related("issue", "issue__project")
    commented = None
    for link in links:
        if link.closed_by_crm_at is not None:
            continue
        who = f" by {html.escape(sender)}" if sender else ""
        bot_update(
            link.issue,
            comment_html=_p(f"The GitHub issue #{number} ({_link(link.url)}) was closed {reason}{who}."),
        )
        commented = link.project_id
    if commented is None:
        return _ignored("No synced work item to tell.")
    return _done("A synced issue was closed on GitHub: commented.", commented)


HANDLERS = {
    "pull_request": _pull_request,
    "check_suite": _checks,
    "check_run": _checks,
    "pull_request_review": _review,
    "issues": _issues,
}


def process_delivery(delivery_pk) -> str | None:
    """Handle one queued delivery and record what came of it. Never raises."""
    with transaction.atomic():
        delivery = GitHubDelivery.objects.select_for_update(skip_locked=True).filter(pk=delivery_pk).first()
        if delivery is None or delivery.status != DeliveryStatus.QUEUED:
            return None
        payload = delivery.payload or {}
        handler = HANDLERS.get(delivery.event)
        try:
            repo = _repo(payload)
            if handler is None:
                result = _ignored(f"The CRM does not act on {delivery.event}.")
            elif repo is not None and not github.owner_allowed(repo):
                result = _ignored("This CRM's GitHub App is not allowed for the repository's owner.")
            else:
                with transaction.atomic():
                    result = handler(delivery, payload)
        except Exception:
            logger.exception("coding: GitHub delivery %s failed", delivery.delivery_id)
            result = Result(DeliveryStatus.FAILED, "Something went wrong on the CRM's side; redeliver it from GitHub.")
        delivery.status = result.status
        delivery.result = result.message[:500]
        delivery.project_id = result.project_id
        delivery.payload = {}
        delivery.processed_at = timezone.now()
        delivery.save(update_fields=["status", "result", "project", "payload", "processed_at", "updated_at"])
    return result.status


# --------------------------------------------------------------------------- closing synced issues


ISSUES_PERMISSION_MISSING = (
    "The CRM's GitHub App cannot close issues in {repo}: give it the Issues: Read and write permission, then accept "
    "the new permission on the installation."
)


def close_synced_issues(issue_id) -> int:
    """Close the GitHub issues a completed work item was synced from (issue sync on). Returns how many were closed."""
    issue = Issue.issue_objects.filter(pk=issue_id).select_related("state").first()
    if issue is None or issue.state is None or issue.state.group != "completed":
        return 0
    closed = 0
    for link in GitHubIssueLink.objects.filter(issue_id=issue_id, closed_by_crm_at__isnull=True):
        coding_settings = _settings(link.project_id)
        if coding_settings is None or not coding_settings.issue_sync:
            continue
        repo = github.parse_repo(f"{github.web_url()}/{link.repo}")
        if repo is None:
            continue
        try:
            token = github.repo_token(repo, github.ISSUES_PERMISSIONS)
            github.close_issue(repo, link.number, token)
        except GitHubError as error:
            missing = error.status in (403, 422) or "permission" in error.message.lower()
            message = ISSUES_PERMISSION_MISSING.format(repo=repo.full_name) if missing else _cut(error.message, 450)
            _sync_error(coding_settings, message)
            record(
                link.workspace_id,
                "github.issue_close_failed",
                "project",
                link.project_id,
                actor_name="GitHub link-back",
                project_id=link.project_id,
                issue=f"{repo.full_name}#{link.number}",
                reason=message,
            )
            continue
        GitHubIssueLink.objects.filter(pk=link.pk).update(closed_by_crm_at=timezone.now())
        _sync_ok(link.project_id)
        closed += 1
    return closed
