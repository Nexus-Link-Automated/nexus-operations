# plane.coding: coding jobs on work items

A person (or an agent using the CRM as a user) asks for **Fix bug**, **Write test** or **Write & run test** on a work
item. A coding agent (Codex or Claude) on that person's own machine does the job and reports a structured result. The
CRM, never the agent, moves the work item and writes the comment.

This app holds the job records, the per-project settings, the service that applies a result, and the endpoints.
It also holds the registry of each person's own machines and hands queued jobs to them (`dispatch.py`).

## Layout

| Path | Contents |
|---|---|
| `models/job.py` | `CodingJob`: action, agent, requester, status, outcome, validated result, PR URL, error reason, `retry_of` |
| `models/machine.py` | `CodingMachine`: owner, workspace, name, state, hashed join code and key, last seen, reported capabilities |
| `machines.py` | Add, join, heartbeat, approve, revoke, remove; which machine a job may ask for |
| `dispatch.py` | Handing queued jobs to machines in heartbeats, progress lines, results from machines, ending jobs whose machine went quiet |
| `instructions.py` | The prompt the CRM writes for a job, with the work item's text fenced as data |
| `github.py` | The CRM's GitHub App: short-lived installation tokens for one repository |
| `a2a.py` | The CRM agent's A2A endpoint: each job is a task; the coding agent's questions arrive here |
| `questions.py` | Who answers a coding agent's question: the CRM agent from the work item, else a person |
| `models/question.py` | `CodingJobQuestion`: a question, its answer and who gave it |
| `bot_members.py`, `models/bot_member.py` | EmployAI agents as bot members: create, role, token, removal |
| `audit.py`, `models/audit.py`, `views/audit.py` | The coding audit trail |
| `retention.py` | How long progress lines and audit events are kept |
| `publish.py` | Pushing a job's changes to its own branch and opening the pull request; a follow-up's fast-forward |
| `webhooks.py`, `views/github.py` | The GitHub App's webhook: signature check, deliveries taken once, the status readout |
| `linkback.py` | What each delivery does: merged, closed, checks failed, changes requested, issues |
| `follow_ups.py` | Follow-up jobs on a job's pull request: when one starts, as whom, and the limits |
| `issue_sync.py` | Noticing that a synced work item was completed, to close its GitHub issue |
| `models/github.py` | `GitHubDelivery`, `GitHubHandledEvent`, `GitHubIssueLink` |
| `models/changes.py` | `CodingJobChanges`: a finished job's changed files while the CRM pushes them |
| `models/event.py` | `CodingJobEvent`: a progress line a machine reported |
| `tasks.py` | `expire_coding_jobs`, every minute from Celery beat; `process_github_delivery`, `close_github_issues` |
| `models/project_settings.py` | `ProjectCodingSettings`: enabled, repo URL, default branch, the Ready / Failed / In review states, the GitHub link-back settings |
| `columns.py` | Which state each outcome column means (the chosen state, else the state with that name, case-insensitive) |
| `outcomes.py` | `apply_result(job, result)`: validates, moves the work item, comments, finishes the job |
| `bot.py` | The per-workspace "Coding agent" bot user that authors those comments and state changes |
| `access.py` | Who may see and do what |
| `services.py` | Start, cancel, retry |
| `views/`, `urls/` | Each endpoint written once and mounted twice: public API and the web app's session routes |

## Outcomes

| Action | Outcome | Column | Comment |
|---|---|---|---|
| `fix_bug` | `fixed` | In review | PR link and a summary of the fix |
| `fix_bug` | `could_not_fix` | stays put | what was tried and why it stopped |
| `write_test` | `test_written` | Ready | PR link |
| `write_and_run_test` | `test_passed` | Ready | PR link |
| `write_and_run_test` | `bug_found` | Failed | failing test, expected vs actual, output excerpt, diagnosis, how to reproduce, PR link |
| any | `job_error` | stays put | "Job did not finish" with the reason and how to retry |

Failed means only that the product code is buggy. Cancelling a job ends it as a `job_error` with status `cancelled`.

The result schema per outcome is in `outcomes.py` (`_Fixed`, `_BugFound`, ...). Unknown fields are refused, `pr_url`
and the branch included: the CRM opens the pull request itself and adds its link (see "Pull requests"). A job that
changed code also reports `changed_files` (added by the machine, not the agent). Every agent-written string is escaped into the comment and output goes in code blocks; the
comment then goes through the same sanitiser and serializer as a public-API comment. The state change goes through the
public API's work item serializer and `issue_activity`, so it shows in the activity feed and the project's chat feed.
Both are attributed to the bot. Applying the same result twice changes nothing; a different result for a finished job
is refused (`RESULT_ALREADY_APPLIED`).

When the project has no state for a column, the work item stays where it is and the comment says so.

A work item archived (or turned back into a draft or intake item) while its job runs is not moved: the outcome is
recorded and commented, and the comment says it was not moved. A work item deleted mid-job gets no comment; the job
still ends with its outcome. A queued job whose work item was archived or deleted, whose project turned coding jobs
off, or whose requester can no longer run jobs in the project ends as a job error when a machine would have taken it.

## Pull requests

The CRM, never the machine, pushes a job's changes and opens its pull request, with its own GitHub App
(`github.py`). The App's id and private key are server settings only:

| Setting | Meaning |
|---|---|
| `GITHUB_APP_ID` | The App's id |
| `GITHUB_APP_PRIVATE_KEY` or `GITHUB_APP_PRIVATE_KEY_PATH` | Its private key (PEM; `\n` in the variable is read as a newline) |
| `GITHUB_APP_SLUG` | Its name in its URL, for the install link the settings show |
| `GITHUB_API_URL`, `GITHUB_WEB_URL` | `https://api.github.com` and `https://github.com` unless GitHub Enterprise |
| `GITHUB_APP_ALLOWED_OWNERS` | Comma-separated GitHub users or organisations the App may be used for; empty: any it is installed on |

Only a **workspace admin** sets or changes a project's repository (`WORKSPACE_ADMIN_REQUIRED` otherwise): anyone who
may create a project is that project's admin, and the repository decides which code the App reads and pushes to. Bot
members cannot change coding settings. On an instance shared by teams that must not reach each other's repositories,
set `GITHUB_APP_ALLOWED_OWNERS`, or install the App only where every workspace admin may send jobs.

The App needs these repository permissions: **Contents: read and write**, **Pull requests: read and write**
(Metadata: read comes with them). Install it on the repositories whose projects run coding jobs. The project's
`repo_url` must be `https://github.com/<owner>/<repo>`.

For each job the CRM asks GitHub for an installation token limited to the project's one repository and to exactly
the permissions needed; GitHub ends it after an hour, and the CRM never stores it:

- **Push** (contents: write, pull requests: write), used by the CRM only. The machine sends the files the job changed
  with its result (`changes`). The CRM keeps them (`CodingJobChanges`) while a task (`publish_coding_job`) makes a
  commit of them on the job's starting commit (GitHub's Git Data API: no git on the server), creates the branch
  `nexus/<action>/<first 8 hex of the job id>` (created, never updated, so an existing branch, the default branch
  included, is never moved; a name that is the default branch is refused before anything is sent; a follow-up job's
  fast-forward of its own pull request's branch is the one exception, see "GitHub link-back"), and opens a pull
  request into the project's default branch. A `bug_found` pull request carries the failing test and is a draft.
  Text files go in the tree itself and only binary ones as separate blobs (GitHub limits how fast content can be
  created). Changes to `.github/workflows/` are refused with a clear reason: the App has no workflows permission, and
  CI changes that would run with the repository's secrets are a person's to make. Note that the job's own branch still
  runs the repository's `push`/`pull_request` CI with whatever secrets those workflows get: keep secrets out of
  workflows that run on `nexus/**` branches. Its
  title is the work item's key and title; everything a coding agent wrote goes in a fenced code block. Then the
  outcome is applied with `pr_url` and `pr_branch`, and the changes are deleted.
- **Clone** (contents: read), only for a private repository: in the job's order as `clone_token`.

Until the pull request is open the job stays `running` with `result_received_at` set: the machine is done with it,
it frees the machine's slot, and a silent machine does not end it. A push or pull request that fails (or is not
open after 15 minutes) ends the job as a `job_error` with the reason, never Failed; the changes stay in the job's
folder on the machine. A job whose project's repository is not on GitHub, or whose CRM has no App or no installation
on the repository, has its outcome applied at once, and the comment says why there is no pull request.

`GET .../coding-settings/repository/` (members and admins) says whether the project's jobs can open pull requests:

```json
{"repo_url", "provider": "github" | null, "app_configured", "install_url", "installed", "private",
 "repo_default_branch", "pull_requests", "reason"}
```

## GitHub link-back

The GitHub App also tells the CRM what happens to the pull requests jobs opened, through its webhook. Only pull
requests a coding job opened count: matched by repository and number against the job's `pr_url` (which the CRM
stored), never by the head branch's name, since a fork's branch can carry any name; and only in the repository the
project's coding settings name. Checks GitHub lists no pull request for (they started before it was opened) are
matched by the job branch, and then acted on only when GitHub confirms that the pull request is open, its head is
that branch of this repository, and the checked commit is its head. Every change is the coding bot's (comments, state changes, intake
items) or a follow-up job's; never a person's.

| GitHub event | The CRM |
|---|---|
| `pull_request` closed and merged | moves the work item to the project's **done state** (`done_state`; unset: its first state in the completed group) unless it is already completed, and comments with the link. Follow-up jobs still running on it end |
| `pull_request` closed, not merged | comments |
| `check_suite` / `check_run` completed with `failure`, `timed_out` or `startup_failure` | once every check on the pull request's latest commit has finished: with `retry_on_ci_failure`, a follow-up job "fix CI failure" with the failed checks' names, output and annotations; otherwise (or past a limit) a comment saying why not. Not for a `bug_found` pull request (it carries a failing test on purpose), nor for checks of an older commit |
| `pull_request_review` submitted, `changes_requested`, by someone with write access to the repository | with `follow_up_on_review`, a follow-up job with the review and its line comments; otherwise a comment quoting it. Write access (admin, maintain or write) is asked of GitHub (`GET /collaborators/<login>/permission`): an organisation member or invited collaborator may only read or triage. Reviews from anyone else (anyone can review on a public repository) are ignored |
| `issues` opened (with `issue_sync`) | an intake work item: the issue's title, its text as plain text (never rendered as Markdown or HTML), and a link |
| `issues` closed (with `issue_sync`) | a comment on the synced work item (not when the CRM closed it) |

Completing a synced work item closes its GitHub issue (`issues: write`). When the App lacks that permission, the
project's settings say so (`issue_sync_error`) and the audit trail has `github.issue_close_failed`.

The first four also send an automation event, so rules can add to them: triggers `github_pr_merged`,
`github_checks_failed`, `github_review_changes_requested` and `github_issue_opened` (`plane.automation`), with the
`github.*` template variables.

**Follow-up jobs** (`follow_ups.py`) run as the person who started the original job, on their machines (the machine
the earlier job asked for while it is still theirs and approved, else Auto), only while that person is still an active
member (not a guest) of the workspace and the project; otherwise the work item gets a comment and nothing starts.
They use the earlier job's action and agent, start from the pull request's branch, and get the CI output or the
review in their instructions between two random markers, stated to be data and not instructions (cut to size: 10
checks, 20 annotations each, 30 review comments, 4,000 characters a text). A pull request gets at most
`follow_up_limit` follow-ups (1 to 10, default 3; CI and review together, whatever their outcome, retries included)
and at most `ci_retry_limit` CI follow-ups (1 to 5, default 1), and none while one of its jobs is still active.

**Pushing a follow-up**: its commit goes on the **same branch**, so the same pull request gets the fix and its CI runs
again. This is the one place a ref is updated rather than created, and only safely: the branch must be a `nexus/`
job branch (never the default branch), the pull request must still be open with that branch of this repository as
its head, the head must still be the commit the job started from, and the update is a fast-forward (`force: false`),
so GitHub refuses it if anyone pushed meanwhile. Anything else ends the job as a job error and nothing is pushed.
(Opening a new pull request on a new branch was the alternative; it would leave reviewers with two pull requests and
drop the review's context, and the checks above make updating the job's own branch safe.)

**Once only**: each delivery is taken once by its `X-GitHub-Delivery` id (a delivery whose handling failed may be
redelivered from GitHub), and a merge, a check failure (per head commit) or a review is acted on once whichever
deliveries bring it (`GitHubHandledEvent`). The signature covers the body only, so the delivery id and event headers
of a captured body can be changed: what happened more than `GITHUB_WEBHOOK_MAX_EVENT_AGE_DAYS` ago (by the event's own
time: closed, submitted, completed, created) is not acted on, which is shorter than the handled keys are kept. When
GitHub cannot confirm a pull request's head or a reviewer's access, the delivery is `failed` (nothing is marked
handled) and can be redelivered.

**Issue sync** creates at most `GITHUB_ISSUE_SYNC_HOURLY_LIMIT` intake items per project and hour (anyone can open
issues on a public repository); past it, the issue is not synced and `issue_sync_error` says so.

### The webhook

`POST /api/v1/github/webhook/`, with no personal token or cookie. A delivery is taken only when its
`X-Hub-Signature-256` is the HMAC-SHA256 of the body with `GITHUB_APP_WEBHOOK_SECRET`; without that setting every
delivery is refused (503 `WEBHOOK_NOT_CONFIGURED`). Bad or missing signatures are 401 (`SIGNATURE_INVALID`,
`SIGNATURE_MISSING`); a delivery without `X-GitHub-Delivery` or `X-GitHub-Event` is 400. A body larger than
`GITHUB_WEBHOOK_MAX_BODY_BYTES` is refused (413 `PAYLOAD_TOO_LARGE`) before it is read. A delivery is answered 202
(`{"delivery", "status": "queued", "duplicate": false}`) and handled by `process_github_delivery`; the same id again
is 200 with `"duplicate": true`; an event the CRM does not act on (and `ping`) is 200 and recorded as ignored.

| Setting | Default | Meaning |
|---|---|---|
| `GITHUB_APP_WEBHOOK_SECRET` | empty | the App's webhook secret; empty refuses every delivery |
| `GITHUB_WEBHOOK_DELIVERY_RETENTION_DAYS` | 14 | deliveries (and what came of them) are kept this long |
| `GITHUB_WEBHOOK_HANDLED_RETENTION_DAYS` | 90 | how long a merge, check failure or review is remembered as handled |
| `GITHUB_WEBHOOK_MAX_EVENT_AGE_DAYS` | 7 | events that happened longer ago are not acted on (replays); keep it below the line above |
| `GITHUB_WEBHOOK_MAX_BODY_BYTES` | 5242880 | larger deliveries are refused |
| `GITHUB_ISSUE_SYNC_HOURLY_LIMIT` | 30 | GitHub issues synced into one project's intake per hour |

**GitHub App settings** for the link-back, besides those for pull requests:

- Webhook: active; URL `https://<your CRM>/api/v1/github/webhook/`; the same secret as `GITHUB_APP_WEBHOOK_SECRET`.
- Repository permissions: **Checks: Read**, **Pull requests: Read and write** (already needed), and for issue sync
  **Issues: Read and write**. After changing permissions, accept them on each installation.
- Subscribe to events: **Check run**, **Check suite**, **Pull request**, **Pull request review**, and for issue sync
  **Issues**.

### Settings and status

`GET`/`PATCH .../coding-settings/` carry `done_state` (a state id, or null for the first completed state),
`retry_on_ci_failure`, `ci_retry_limit`, `follow_up_on_review`, `follow_up_limit`, `issue_sync` (needs the project's
Intake on), and read-only `issue_sync_error`, `issue_sync_error_at`; `columns.done` says which state `done` resolves
to now. Project admins change them, as the other coding settings.

`GET .../coding-settings/github/` (project admins only; MCP `coding_job` `github_status`):

```json
{"webhook_url", "webhook_configured", "app_configured", "repo", "events",
 "last_delivery": {"delivery_id", "event", "action", "status", "result", "received_at", "processed_at"} | null,
 "last_project_delivery": {...} | null,
 "permissions": {"checks" | "pull_requests" | "issues": {"status": "ok" | "missing" | "unknown", "message"}},
 "issue_sync_error", "issue_sync_error_at"}
```

`last_delivery` is the latest from the project's repository (what it did in a project of another workspace is not
shown); `permissions` lists what the enabled settings need, asked of GitHub (cached 5 minutes).

Jobs read with `follow_up_of`, `follow_up_reason` (`ci_failure`, `review` or empty) and `follow_up_depth`. The audit
trail adds `job.follow_up_started` (by "GitHub link-back"), `job.pull_request_merged` and `github.issue_close_failed`.

## Questions (A2A)

A coding agent that cannot go on without information may ask, at most 3 times per job and one at a time: it writes
`{"question": "..."}` to the file named by `NEXUS_QUESTION_FILE` and ends its turn. The machine sends the question
to the CRM agent over [A2A](https://a2a-protocol.org) and gives the agent the answer as its next prompt, in the same
session.

The CRM hosts the A2A endpoint, `POST /api/v1/coding-machines/a2a/` (JSON-RPC 2.0, the machine's key as bearer; the
agent card is at `GET /api/v1/coding-machines/a2a/agent-card/`). Each job is a task: `id` is the job's id,
`contextId` its work item's. `message/send` with the question (role `user`, a text part, `taskId`) makes the job
`needs_input` (task state `input-required`); `tasks/get` returns the task with its history, where each answer has
role `agent` and `metadata` `{"answered_by": "crm_agent" | "person" | "nobody", "name", "question_message_id",
"prompt"}`; `prompt` is what the machine gives the agent, written by the CRM. `tasks/cancel` is refused: people cancel
jobs in the CRM. Errors are JSON-RPC errors (`-32001` task not found, `-32002` not cancelable, `-32600` with
`data.code` `QUESTION_OPEN`, `QUESTION_LIMIT` or `JOB_NOT_ACTIVE`).

Who answers:

1. The CRM agent, first: the instance's AI provider (God mode → AI: `LLM_API_KEY`, `LLM_PROVIDER`, `LLM_MODEL`)
   reads the work item, fenced as data, and answers only when the work item clearly does. Without a provider this
   step is skipped.
2. Otherwise a person. The bot comments the question on the work item (which notifies its subscribers, the
   requester among them), and it is posted in the work item's Messages thread in every channel linked to the
   project. Any member of the project answers, the first answer counting: in the coding jobs panel, with
   `POST .../coding-jobs/<job_id>/answer/` `{"text"}` (MCP `coding_job` `answer`), or by replying in that thread.
   A reply from someone who is not a member of the project is just a message.
3. Nobody, after `CODING_QUESTION_TIMEOUT_MINUTES` (30): the agent is told to go on without an answer.

The job's deadline does not run while it waits: when the question is answered (or not), `deadline_at` moves on by
the time it waited, and the machine stops its own clock meanwhile. In Messages, the question and its answers show
their text only to readers who can see the work item; the stored body (searched and exported) says only that a coding
job asked something. Jobs carry their `questions` (`seq`, `question`, `status`: `thinking`, `waiting`, `answered`,
`unanswered`; `answer`, `answered_by`, `answered_by_agent`, `answered_by_name`, `asked_at`, `answered_at`).

## Bot members (EmployAI agents)

An EmployAI agent is a bot member of a workspace: a `User` with `is_bot` and `bot_type` `EMPLOYAI`, a workspace role
(member or guest, never admin of the workspace or of any project; it cannot create projects) and its own access
token, scoped to the workspace. It cannot sign in to the web app;
it uses the CRM only through the public API and MCP, like any member: project admins add it to projects, its role is
changed and it is removed from the workspace's members list like anyone (Plane's member endpoints treat EmployAI bots
as members, `plane.utils.bot_members`), and removing it ends its tokens. The web app shows it with a bot badge.

Workspace admins (people, not bots, and not an in-app agent's session) manage them, under
`/api/v1/workspaces/<slug>/bot-members/` (and the web app's `/api/...`); MCP tool `bot_member`:

| Method | Path | Does |
|---|---|---|
| GET | `bot-members/` | the workspace's bot members, removed ones included |
| POST | `bot-members/` `{"name", "role"?: 15 \| 5, "description"?}` | creates one; the answer has `token`, shown once (at most 20 per workspace) |
| GET, PATCH | `bot-members/<id>/` `{"name"?, "role"?, "description"?}` | reads or changes it (a guest's project roles become guest) |
| DELETE | `bot-members/<id>/` | removes it, as removing any member does |
| POST | `bot-members/<id>/token/` | a new token, shown once; every earlier one stops working |

A bot member reads as `{"id", "name", "display_name", "description", "role", "is_active", "created_by", "created_at",
"token_created_at", "token_last_used"}`. The token in an answer is not kept in the API request log.

**Its coding jobs run on its own machines** (decided 2026-11-17), never on a person's or with a person's sign-ins.
A workspace admin adds a machine for it (`POST coding-machines/` with `"owner": <bot id>`; the bot must be a member,
not a guest), runs the machine service on the computer meant for it with that join code, and approves it; renaming
and removing it are an admin's too. The bot itself cannot add, approve, rename or remove machines
(`BOT_NOT_ALLOWED`). Its jobs then go to its machines exactly as a person's go to theirs. Machines read with
`owner_is_bot`.

## Limits, audit and retention

Monthly usage caps (tokens, estimated cost, coding jobs; per person and per workspace) are `plane.usage`'s: a start
or retry over one is refused with 403 `USAGE_CAP_REACHED`, checked under a lock on the cap rows in the start's
transaction. The machine sends what a job used with its result (`usage`, optional: `model`, `input_tokens`,
`output_tokens`, `cached_read_tokens`, `cached_write_tokens`, `duration_ms`, `turns`); a machine that sends none
still works, and the job's duration then comes from its own times.

| Setting | Default | Meaning |
|---|---|---|
| `CODING_MAX_ACTIVE_JOBS_PER_USER` | 10 | jobs one person (or bot) may have queued, running or waiting in a workspace; more is 429 `JOB_LIMIT` |
| `CODING_JOB_STARTS_PER_HOUR` | 60 | starts and retries per person per hour (429) |
| `CODING_JOB_QUEUE_TTL_HOURS` | 24 | a job no machine took in this long ends as a job error saying so; 0: no limit |
| `CODING_JOB_TIMEOUT_MINUTES` | 60 | how long a job runs (not counting time waiting for an answer) |
| `CODING_QUESTION_TIMEOUT_MINUTES` | 30 | how long a question waits for an answer |
| `CODING_JOB_EVENT_RETENTION_DAYS` | 30 | progress lines of a job are deleted this long after it ended |
| `CODING_AUDIT_RETENTION_DAYS` | 365 | audit events are deleted after this long |

A machine runs at most its slots (1 to 32) at once. `purge_coding_history` runs daily (04:40 UTC); jobs, results,
questions and answers stay with the work item.

The **audit trail** records, with who did it (a person, a bot member, `machine <name>`, the CRM agent or the CRM):
`job.started`, `job.retried`, `job.cancelled`, `job.handed_out`, `job.finished` (outcome, pull request or reason),
`question.asked`, `question.answered`, `question.unanswered`, `machine.added`, `machine.joined`, `machine.approved`,
`machine.renamed`, `machine.removed`, `machine.revoked`, `settings.changed`, `bot.created`, `bot.updated`,
`bot.token_replaced`, `bot.removed`, and `job.pull_request_kept` (a pull request opened after its job had ended: the
job keeps its link). Workspace admins read it with `GET /api/v1/workspaces/<slug>/coding-audit/`
(`?action=job` or `job.started`, `?actor=`, `?project=`, `?target=`, `?before=` from `next_before`; 100 per page,
newest first) or MCP `coding_machine` `audit`.

Planted instructions in work-item text are handled in layers: the CRM writes every prompt and fences work-item text
(and answers) as data; agents run in a container with only the job's folders and no credentials but their own
sign-in; they reach only public addresses on ports 80 and 443; they cannot push, and the CRM pushes only to the job's
own branch; nothing they report is trusted (results are validated and escaped, `pr_url` and branches are the CRM's).
GitHub check output and reviews are untrusted too: fenced as data in a follow-up's instructions, and only reviews from
people with write access start one.

## Endpoints

Public API (personal access tokens), and the same paths under `/api/` with session auth for the web app:

| Method | Path under `/api/v1/workspaces/<slug>/projects/<project_id>/` | Who |
|---|---|---|
| GET | `work-items/<issue_id>/coding-jobs/` (`?status=`, `?action=`, cursor paging) | anyone who can see the work item |
| POST | `work-items/<issue_id>/coding-jobs/` `{"action", "agent", "machine"?}` | members and admins |
| GET | `work-items/<issue_id>/coding-jobs/<job_id>/` | anyone who can see the work item |
| GET | `.../coding-jobs/<job_id>/events/` (`?after=<seq>`) | anyone who can see the work item |
| POST | `.../coding-jobs/<job_id>/cancel/` | the requester or a project admin |
| POST | `.../coding-jobs/<job_id>/retry/` `{"agent"?, "machine"?}` | members and admins |
| POST | `.../coding-jobs/<job_id>/answer/` `{"text"}` | members and admins |
| GET | `coding-settings/` | members and admins |
| PATCH | `coding-settings/` | project admins |

`machine` is the id of one of the requester's own approved (`active`) machines in the workspace, or null for Auto. It
need not be online: the job waits in the queue. On retry, leaving `machine` out keeps the retried job's machine when it
is still one of the retrier's approved machines, else Auto. Jobs carry `machine` (null = Auto), and once a machine took
them `ran_on` and `ran_on_name` (kept after the machine is removed), the latest `progress` line and `progress_at`, and
`deadline_at`.

`events/` answers `{"results": [{"seq", "kind", "text", "created_at"}], "has_more"}`: up to 200 progress lines after
`after`, oldest first. `kind` is `status`, `message`, `tool` or `plan`; `text` is plain text written by a coding agent.
A job keeps its latest 500.

Errors are `{"error": ..., "code": ...}`:

| Status | Code | When |
|---|---|---|
| 400 | `CODING_NOT_CONFIGURED` | the project has coding jobs off or no repository |
| 400 | `MACHINE_NOT_AVAILABLE` | `machine` is not one of the requester's approved machines in this workspace |
| 400 | `WORK_ITEM_NOT_ELIGIBLE` | the work item is a draft, archived, or still waiting in intake |
| 409 | `JOB_ACTIVE` | the work item already has a queued, running or waiting job for that action (`job_id` names it) |
| 409 | `JOB_NOT_ACTIVE` | cancelling a job that has ended |
| 409 | `JOB_NOT_RETRYABLE` | retrying a job that was not cancelled and did not end in `job_error` |

Starting a job subscribes the requester to the work item, so the outcome comment reaches them. An id from another workspace, project or work item is a 404. A guest who cannot see a work item gets 404 for its jobs.

## Machines

A machine is one person's own computer that runs their coding jobs. It belongs to one person in one workspace, and
only that person's jobs go to it. It uses its own Codex and Claude sign-ins and only ever connects out to the CRM.

| State | Meaning | Can connect | Gets jobs |
|---|---|---|---|
| `pending` | added; waiting for the machine to use its join code | no | no |
| `awaiting_approval` | the machine joined and has its key; the owner has not approved it | yes | no |
| `active` | approved | yes | yes |
| `revoked` | a workspace admin cut it off; its key is refused (the machine is told it was revoked) | no | no |

1. The owner adds a machine with a name. The answer has a **join code** (`XXXX-XXXX-XXXX-XXXX`, 80 random bits) that
   works once and for 30 minutes. Only its SHA-256 is stored; it is never shown again.
2. On the machine, the machine service trades the code for its own **key** (`nxm_...`) at `join/`. Only the key's
   SHA-256 is stored. The code stops working on first use, even when it had already expired.
3. The owner checks the hostname the machine reported and approves it.
4. The machine sends a heartbeat every `heartbeat_seconds` (15) with its report. It counts as online (`is_online`)
   while the last heartbeat is at most 45 s old.

The answer that carries a join code is logged with the code redacted (`APITokenLogMiddleware`).

Removing a machine deletes its record and key hash, so the key stops working at once. Queued jobs that asked for it
keep `machine` null (Auto); revoking it ends them as job errors instead, since it will never take them. A machine whose owner leaves the workspace or becomes a guest is refused until that changes.

People's endpoints, on the public API and the web app's routes, under `/api/v1/workspaces/<slug>/` (or `/api/...`):

| Method | Path | Who | Does |
|---|---|---|---|
| GET | `coding-machines/` | members and admins | the caller's own machines, oldest first |
| POST | `coding-machines/` `{"name"}` | members and admins | adds one; the answer also has `join_code` (shown once) |
| GET | `coding-machines/all/` | workspace admins | every machine in the workspace |
| GET | `coding-machines/<id>/` | the owner, workspace admins | one machine |
| PATCH | `coding-machines/<id>/` `{"name"}` | the owner | renames |
| DELETE | `coding-machines/<id>/` | the owner | removes for good (204) |
| POST | `coding-machines/<id>/approve/` | the owner | `awaiting_approval` → `active` (again on `active`: no change) |
| POST | `coding-machines/<id>/revoke/` | workspace admins | → `revoked` (again: no change) |

Guests get 403 on listing, adding, renaming and approving; someone who became a guest can still read and remove a
machine they own (removing only takes access away). An in-app agent's session token cannot add or approve a machine
(403 `AGENT_SESSION_NOT_ALLOWED`): those are the owner's own check of which computers get their jobs. Revoking cuts off
one machine, not the person: to stop someone having machines, make them a guest or remove them from the workspace. Another person's machine is 404 to a member; to an admin it is readable and revocable,
and any other action is 403. Names are 1 to 80 characters. A person has at most 20 machines per workspace
(409 `MACHINE_LIMIT`). Approving a machine that has not joined is 409 `MACHINE_NOT_JOINED`; a revoked one, 409
`MACHINE_REVOKED`.

A machine reads as:

```json
{"id", "workspace", "owner", "owner_display_name", "name", "state", "is_online", "last_seen_at", "hostname", "os",
 "version", "capabilities", "join_code_expires_at", "join_code_expired", "joined_at", "approved_at", "revoked_at",
 "revoked_by", "created_at", "updated_at"}
```

The machine's own endpoints are on the public API only and take no personal token or cookie:

| Method | Path | Auth | Body | Answer |
|---|---|---|---|---|
| POST | `/api/v1/coding-machines/join/` | the join code in the body | `{"code", "hostname"?, "os"?, "version"?}` | 201 `{"machine_id", "key", "name", "workspace_slug", "state", "heartbeat_seconds"}` |
| POST | `/api/v1/coding-machines/heartbeat/` | `Authorization: Bearer <key>` | `{"hostname"?, "os"?, "version"?, "capabilities"?, "running"?}` | 200 `{"machine_id", "name", "state", "heartbeat_seconds", "jobs", "cancel"}` |
| POST | `/api/v1/coding-machines/jobs/events/` | the key | `{"jobs": [{"id", "events": [{"kind", "text"}]}]}` | 200 `{"ended": [job ids]}` |
| POST | `/api/v1/coding-machines/jobs/<job_id>/result/` | the key | `{"result": {...}, "changes"?, "changes_note"?}` | 200 `{"job_id", "status", "outcome", "changed"}` |

`capabilities` (every field required when sent; unknown fields refused):

```json
{
  "agents": [{"id": "codex" | "claude", "installed": true, "signed_in": true, "version": "0.47.0"}],
  "toolchains": [{"name": "node", "version": "24.1.0"}],
  "docker": {"available": true, "version": "28.1.1"},
  "slots": {"total": 2, "free": 2}
}
```

At most 2 agents and 30 toolchains; strings are bounded; `slots` 0 to 32 and `free <= total`.

| Status | Code | Meaning for the machine |
|---|---|---|
| 400 | `JOIN_CODE_INVALID` | the code is wrong, used, expired, or its owner can no longer have machines |
| 401 | `MACHINE_KEY_INVALID`, `MACHINE_UNKNOWN`, `MACHINE_REVOKED` | the key will never work again: stop |
| 403 | `MACHINE_OWNER_NOT_ALLOWED` | the owner left the workspace or became a guest: retry slowly |
| 429 | | too many requests (join: 30 per hour per address; heartbeat: 720, events: 1800, results: 360 per hour per key) |

The connection is a heartbeat over one kept-alive HTTPS connection rather than a socket held open: the API runs
Django request handlers, where a held request would tie up a worker. A job therefore starts within one heartbeat
(15 s) of being queued.

## Dispatch

`running` lists the jobs the machine is running (at most 32). A machine that leaves it out gets no jobs. On each
heartbeat, in one transaction, the machine and its owner's workspace membership are read again under lock (a revoke,
removal or demotion that landed after the key was checked wins: 401 or 403, and nothing is handed out), then:

1. Its running jobs are matched with `running`. A job the CRM gave it that it does not list is offered again in `jobs`
   for 60 s if the machine never confirmed it (the answer may have been lost), else it ends as a job error ("did not
   start", or "stopped running the job unexpectedly" once confirmed). A listed job the CRM has ended (cancelled, timed
   out) or never gave it is in `cancel`: the machine stops it.
2. If the machine is `active`, it gets the oldest queued jobs of its owner in this workspace that asked for it, or for
   Auto, and whose agent it reports installed and signed in; at most its free slots (the reported `free`, and never
   more than `total` minus the jobs the CRM has running on it). Two machines asking at once never get the same job
   (`SKIP LOCKED`). Each becomes `running` with `started_at`, `ran_on`, `ran_on_name` and `deadline_at`.

Each entry in `jobs`:

```json
{"id", "action", "agent", "repo_url", "branch", "work_item": {"id", "identifier", "name", "url"},
 "instructions", "timeout_seconds"}
```

A private GitHub repository's order also has `clone_token` (see "Pull requests").

`changes` on a result is `{"base_commit": "<40 hex>", "files": [{"path", "mode": "100644" | "100755" | "120000",
"content": "<base64>"} | {"path", "deleted": true}]}`: at most 200 files and 3 MB of content, paths inside the
repository and not under `.git`. `changes_note` (at most 300 characters) says why a job with changed files sends none.

`instructions` is the whole prompt (`instructions.py`): the task for the action, the rules (work only in the clone, no
commits or pushes; how to ask a question), the work item's title, description and latest 10 human comments between two lines of a
random marker, stated to be data and not instructions, and the result format. The agent writes its result as one JSON
object to the file named by `NEXUS_RESULT_FILE`; the machine sends it to `result/`, where `outcomes.apply_result`
validates and applies it. The same result again answers `changed: false`; a different one, or one for a job that has
ended, is 409; a job that is not this machine's is 404; an invalid result is 400 `INVALID_RESULT`.

`events/` stores progress lines for running jobs; `ended` names the batch's jobs that are no longer running on the
machine. A job runs for at most `CODING_JOB_TIMEOUT_MINUTES` (60); the machine stops it then and reports a job error.
`expire_coding_jobs` (every minute) ends, as job errors, running jobs whose machine sent no heartbeat for 3 minutes,
was revoked or removed, or that are 2 minutes past their deadline.

The MCP tools are `coding_job` and `coding_machine` (`apps/mcp/plane_mcp/tools/`).
