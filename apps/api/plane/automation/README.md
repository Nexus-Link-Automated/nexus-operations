# plane.automation: automation rules

A rule is **a trigger, conditions and ordered actions**, scoped to a project (or to the whole workspace when it has
no project). When the trigger fires and the conditions hold, the actions run in order as the workspace's
**Automation** bot, and the run is logged with its event, each comparison and each action's result.

Plane's own project automations (auto-archive and auto-close) are separate and unchanged.

## Layout

| Path | Contents |
|---|---|
| `models/rule.py` | `AutomationRule`: scope, trigger type and config, conditions, actions, owner, limits, schedule times |
| `models/run.py` | `AutomationRun`: event, rule snapshot, condition results, action results; unique per (rule, event id) |
| `models/agent_task.py` | `AutomationAgentTask`: an agent session a run_agent_task action started, its bridge session id and outcome |
| `registry.py` | `TriggerType` and `ActionType` base classes and their registries; config checked with JSON schema |
| `triggers.py` | The trigger types |
| `actions/` | The action types: `work_item.py`, `notify.py`, `coding.py`, `webhook.py`, `agent.py` |
| `agent_task.py` | Agent tasks: the checks, the bridge session, its report, posting the answer, timeouts |
| `recipes.py` | Ready-made rules served with the types (morning intake triage, weekly project status, stale item sweep) |
| `conditions.py` | Condition fields, operators, validation and evaluation (AND / OR groups) |
| `cron.py` | Five-field cron in a time zone: parsing and the next time, across daylight saving changes |
| `templates.py` | `{{variables}}` in comment, message and work item text |
| `events.py` | Events, and the one place work item changes are noticed (`issue_activity` calls `queue_work_item_event`) |
| `signals.py` | Customer requests created |
| `engine.py` | Dispatch with the guards, executing a run, schedules, dry run, retention |
| `tasks.py` | `dispatch_automation_event`, `execute_automation_run`, `run_scheduled_automations` (every minute, also times out agent tasks), `start_agent_task`, `purge_automation_runs` (daily) |
| `bot.py` | The per-workspace "Automation" bot user |
| `access.py`, `services.py` | Who may do what; checking and saving rules |
| `views/`, `urls/` | Each endpoint written once and mounted twice: public API (`/api/v1/`) and the web app's routes (`/api/`) |

## Triggers

| Key | Fires when | Config |
|---|---|---|
| `work_item_created` | a work item is created (not drafts or intake) | – |
| `work_item_updated` | a work item changes | `field`, `from`, `to` (ids or values) |
| `state_changed` | the state changes | `from_state_id`, `to_state_id`, `to_state_group` |
| `label_added` | a label is added (project rules) | `label_id` |
| `assignee_changed` | someone is assigned or unassigned | `assignee_id`, `change`: added / removed / any |
| `comment_added` | a comment is added | `contains` |
| `customer_request_created` | a customer request is created (workspace rules) | – |
| `sla_warning`, `sla_breached` | a customer request's SLA clock passes its warning threshold or target (`plane.sla`); the work item is the request's primary one, if any | `metric` (`first_response`, `resolution`), `policy_id` |
| `schedule` | at the times a cron expression names, in a time zone | `cron`, `timezone` (default UTC) |
| `manual` | someone runs it by hand, on a work item they choose | – |
| `github_pr_merged` | a pull request a coding job opened was merged (after the CRM moved the item) | – |
| `github_checks_failed` | CI failed on the latest commit of such a pull request | – |
| `github_review_changes_requested` | a reviewer with write access asked for changes on one | – |
| `github_issue_opened` | issue sync made a GitHub issue an intake item (project rules; no work item) | – |

The `github_*` triggers come from the GitHub App's webhook (`plane.coding.linkback`); their events carry a `github`
object (`repo`, `number`, `url`, `title`, `actor`, `checks`), shown to templates as `{{github.url}}` and the like.

## Actions

| Key | Does | Needs a work item |
|---|---|---|
| `set_state` | a state of the project (`state_id`), or the first state of a group (`state_group`) | yes |
| `set_priority`, `set_due_date` | priority; a date, N days from now, or clear | yes |
| `set_assignees`, `set_labels` | add / remove / set (project rules) | yes |
| `add_comment` | a comment as the bot (plain text with variables) | yes |
| `notify` | an automatic message in a channel, or a DM from the bot | no |
| `start_coding_job` | a coding job requested by the rule's owner (project rules); whoever changes the trigger, conditions or actions of such a rule becomes its owner | yes |
| `call_webhook` | a signed POST to a public URL | no |
| `create_work_item` | a work item as the bot; later actions act on it when the run had none. A workspace rule names a project the person saving it is a member of | no |
| `run_agent_task` | an agent from the registry works on a prompt with the rule owner's rights; its answer goes to a channel, a DM to the owner, or a comment (see below) | for a comment |

Everything an action names (state, labels, people, channel, project) must be in the rule's workspace and project; it
is checked when the rule is saved and again just before it runs.

## Agent tasks (`run_agent_task`)

Config: `agent_id` (an enabled agent; the types list them under `agents`), `prompt` (with `{{variables}}`),
`permission_level` (`read_only` or `ask_writes`), `output` (`channel` with `channel_id`, `owner_dm`, or
`work_item_comment`) and `max_minutes` (1 to 60, default 10).

- **Asynchronous.** The action records an `AutomationAgentTask` and the run is `waiting`. Once the run is saved, the
  `start_agent_task` task asks the agent bridge for a session (`POST /internal/channel-sessions`, the route channel
  mentions use) as the rule's owner. The bridge reports to `POST /api/internal/chat/agent-replies/`, whose
  `finish_run` hands sessions it does not know as mentions to `agent_task.finish_agent_session`. The answer is
  posted, and the run is `succeeded`, or `failed` when the agent failed or ran out of time. Later actions of the rule
  do not wait for it.
- **Rights** (`acts_as_owner`). The agent acts as the rule's owner. Whoever changes what such a rule does becomes its
  owner, and only its owner and admins run it by hand (`RULE_RUN_NOT_ALLOWED`). When the rule is saved, the person
  saving it must be an admin or member of the workspace (and project) and in the chosen channel. The same holds for
  the owner when it runs, when the bridge is asked, and when the answer comes back (with the run's work item, of
  that work item's project). Otherwise the run fails and nothing is posted.
- **Levels.** Nobody can answer a permission prompt in an unattended session, so both levels run at the bridge's
  `ask_writes`: reads run, and every write is refused. `read_only` tells the agent not to try. `ask_writes` asks it to
  try the changes it would make, and the answer lists each refused one as a proposed change. Never `yolo`.
- **Who reads the answer.** The agent reads with its owner's rights, so the answer may hold anything the owner can
  read in the project. In a channel it is kept to the project's admins and members (`post_message(project_id=...)`,
  and, with a work item, to those who can see it as well); other channel members, the project's guests among them,
  see only that an automation posted. A workspace rule without a work item has no project to keep it to: everyone
  in the channel reads it. A comment is read by everyone who can see the work item, guests who can see it included.
  The answer is Markdown made safe (`plane.chat.markdown`): no raw HTML and no images, links only to http(s) and
  mailto addresses.
- **Not sensitive, but locked for agent sessions** (`agent_session_locked`). Every target is inside the workspace,
  posted as the Automation bot. But an agent session may not add or change this action, change the trigger,
  conditions or `run_on_automation_events` of a rule that has one, or switch such a rule on
  (`AGENT_SESSION_NOT_ALLOWED`): an agent could otherwise leave behind an agent that keeps working, unattended, with
  its person's rights. Renaming it, switching it off and removing the action stay open.
- **Limits.** `AUTOMATION_AGENT_TASKS_PER_RULE` (1) runs with agent tasks going at once per rule (a rule's own run
  may have several): past that the run fails.
  `AUTOMATION_AGENT_TASKS_PER_WORKSPACE` (3) per workspace: past that the run is retried like a webhook that is down.
  A busy or unreachable bridge (429, 5xx, no connection, or a session it could not open) is tried 4 times, 30 s,
  1 min and 2 min apart. A request the bridge took but did not answer in time is not sent again (it may be running,
  and a second session would cost twice and drop the first answer): the bridge's report settles it, or it times out.
  A session the bridge never reports on times out `max_minutes` + 2 min after it started.
  `agent_task.check_agent_budget(owner, workspace)` applies the monthly usage caps (`plane.usage.services.cap_refusal`),
  and each session's report is recorded as the owner's agent turn (`agent_task.record_session_usage`).
- **Run log.** The action's `detail` shows the session id, its state, attempts, the number of refused tool calls and
  a link to the answer (`output_ref.url`). The answer itself is never logged: every project member reads the run log,
  and the answer may have gone to the owner's DM. A failure is also noted where the answer would have gone.

## Recipes

`recipes` in the types: ready-made rules the builder (or an agent) starts from, never stored. Each has the rule to
create (a schedule in the workspace's time zone and a `run_agent_task` posting in a channel) and `to_fill`, the places
only the user can choose (the agent and the channel):

- **Morning intake triage**: weekdays at 08:00, new intake items with suggested labels and priorities.
- **Weekly project status**: Mondays at 09:00, last week's done, in progress, and blocked work items.
- **Stale item sweep**: daily at 09:30, open work items nobody updated for 14 days, with a nudge for each.

## Guards

- A rule never reacts to a change its own actions made.
- Changes made by the Automation bot are ignored unless the rule sets `run_on_automation_events`; chains stop at
  `AUTOMATION_MAX_DEPTH` (3), logged as a skipped run.
- `max_runs_per_hour` (60) per rule, counting runs whose conditions held (or are still to be checked); events past it
  are dropped and counted (`rate_limited_count`). Runs by hand past it get 429 `RULE_RATE_LIMITED`.
- `(rule, event id)` is unique; a retried run (webhook down, database blip: up to 3 attempts with growing delays)
  skips the actions that already succeeded; each action's result is saved in the same transaction as its changes. A
  run is stopped after 120 seconds. A webhook's answer is read up to 4 KB (500 characters are logged).
- Agent sessions cannot add or change a `call_webhook` or `run_agent_task` action, nor change the trigger,
  conditions or `run_on_automation_events` of a rule that has one, nor switch on a rule with a `run_agent_task`
  (`AGENT_SESSION_NOT_ALLOWED`; `agent_session_locked` in the types).

## Permissions

Project rules: project members see them, their runs and the types, and may test and run them by hand; project admins
(or workspace admins who are members of the project) create, change and delete them. Workspace rules: the same with
workspace members and workspace admins. Guests have no access. A rule that starts a coding job or an agent task, or calls a
webhook, is run by hand only by its owner or those who may change it (403 `RULE_RUN_NOT_ALLOWED`); dry runs stay open to members. A workspace rule's runs are listed to each reader only
for the projects they are a member of (and the runs about no project).

Customer data (a customer's or a customer request's name) is for workspace admins. A `customer_request_created`
event carries ids only, so the run log never stores the names; actions and conditions look them up when they run,
for workspace rules only. `{{customer_request.name}}` and `{{customer.name}}` render as nothing in a project rule,
and a project rule cannot have a `customer_request.name` condition (400); the value such a comparison saw is never
recorded. As a second line, run list and detail cut the event's customer parts down to ids, and drop names from the
action results of a run set off by a customer request, for everyone but workspace admins.

## Endpoints

On `/api/v1/` (personal access tokens) and `/api/` (the web app), under `workspaces/<slug>/projects/<project_id>/`
for project rules or `workspaces/<slug>/` for workspace rules:

| Method and path | |
|---|---|
| `GET, POST automations/` | list (`enabled`, `trigger_type`), create |
| `POST automations/test/` | dry run of an unsaved rule (`work_item_id`) |
| `GET, PATCH, DELETE automations/<rule_id>/` | read, change (`{"enabled": false}` switches off), delete |
| `POST automations/<rule_id>/test/` | dry run (`work_item_id`) |
| `POST automations/<rule_id>/run/` | run by hand (`work_item_id`), 202 with the queued run |
| `GET automations/<rule_id>/runs/`, `.../runs/<run_id>/` | run history (`status`, `work_item_id`), run detail |
| `GET workspaces/<slug>/automation-types/` | trigger and action types with their schemas, condition fields, variables, the enabled agents, recipes |

## Adding a trigger or an action

Subclass `TriggerType` or `ActionType` in `registry.py`, give it a `key`, a JSON `schema` for its config, `clean`
(check what it names against the rule's scope) and `matches` or `run`, and decorate it with `register_trigger` /
`register_action` in a module imported by `triggers.py` or `actions/__init__.py`. The types endpoint, the rule
builder and the MCP tool pick it up from the registry.
